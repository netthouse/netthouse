// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { NetthouseFeeSplitter } from "../src/NetthouseFeeSplitter.sol";
import { MockEip3009USDC } from "../test/MockEip3009USDC.sol";

interface VmAnvilScript {
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest)
        external
        returns (uint8 v, bytes32 r, bytes32 s);
}

/// @notice Runs only against a local, non-forked Anvil node with chain ID 31337.
/// @dev Uses public Anvil development keys and a test-only token. Never point this script at a public RPC.
contract AnvilFeeSplitIntegrationRunner {
    struct SignedCase {
        NetthouseFeeSplitter.FeeQuote quote;
        NetthouseFeeSplitter.ReceiveAuthorization authorization;
        bytes quoteSignature;
        bytes buyerSignature;
    }

    MockEip3009USDC public immutable token;
    NetthouseFeeSplitter public immutable splitter;
    address public immutable buyer;
    address public immutable seller;
    address public immutable feeRecipient;

    event AnvilIntegrationAssertions(
        address indexed token,
        address indexed splitter,
        address indexed buyer,
        bytes32 successfulQuoteId,
        bool replayRejected,
        bool sellerTransferRollback,
        bool feeTransferRollback
    );

    constructor(
        MockEip3009USDC token_,
        NetthouseFeeSplitter splitter_,
        address buyer_,
        address seller_,
        address feeRecipient_
    ) {
        token = token_;
        splitter = splitter_;
        buyer = buyer_;
        seller = seller_;
        feeRecipient = feeRecipient_;
    }

    function run(
        SignedCase calldata successfulCase,
        SignedCase calldata sellerFailureCase,
        SignedCase calldata feeFailureCase
    ) external {
        uint256 gross = successfulCase.quote.gross;
        uint256 fee = _calculateFee(gross, successfulCase.quote.feeBps);
        uint256 sellerNet = gross - fee;
        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);
        uint256 feeBefore = token.balanceOf(feeRecipient);

        bytes32 quoteId = splitter.splitAndSettle(
            successfulCase.quote,
            successfulCase.authorization,
            successfulCase.quoteSignature,
            successfulCase.buyerSignature
        );

        require(quoteId == splitter.quoteDigest(successfulCase.quote), "wrong quote id");
        require(token.balanceOf(buyer) == buyerBefore - gross, "buyer balance after settlement");
        require(token.balanceOf(seller) == sellerBefore + sellerNet, "seller net mismatch");
        require(token.balanceOf(feeRecipient) == feeBefore + fee, "fee mismatch");
        require(token.balanceOf(address(splitter)) == 0, "splitter retained tokens");

        bool replaySucceeded = _trySettle(successfulCase);
        bool replayRejected = !replaySucceeded;
        require(replayRejected, "replay unexpectedly succeeded");
        require(token.balanceOf(buyer) == buyerBefore - gross, "replay changed buyer balance");

        bool sellerRollback = _assertRollback(sellerFailureCase, seller);
        bool feeRollback = _assertRollback(feeFailureCase, feeRecipient);

        emit AnvilIntegrationAssertions(
            address(token),
            address(splitter),
            buyer,
            quoteId,
            replayRejected,
            sellerRollback,
            feeRollback
        );
    }

    function _assertRollback(SignedCase calldata testCase, address failingRecipient)
        private
        returns (bool)
    {
        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);
        uint256 feeBefore = token.balanceOf(feeRecipient);
        uint256 splitterBefore = token.balanceOf(address(splitter));

        token.setFailRecipient(failingRecipient);
        bool success = _trySettle(testCase);
        token.setFailRecipient(address(0));

        require(!success, "configured transfer failure did not revert");
        require(token.balanceOf(buyer) == buyerBefore, "rollback changed buyer balance");
        require(token.balanceOf(seller) == sellerBefore, "rollback changed seller balance");
        require(token.balanceOf(feeRecipient) == feeBefore, "rollback changed fee balance");
        require(
            token.balanceOf(address(splitter)) == splitterBefore, "rollback left splitter funds"
        );
        require(
            !token.authorizationState(buyer, testCase.authorization.nonce),
            "rollback consumed authorization"
        );
        return true;
    }

    function _trySettle(SignedCase calldata testCase) private returns (bool success) {
        bytes memory callData = abi.encodeCall(
            NetthouseFeeSplitter.splitAndSettle,
            (
                testCase.quote,
                testCase.authorization,
                testCase.quoteSignature,
                testCase.buyerSignature
            )
        );
        (success,) = address(splitter).call(callData);
    }

    function _calculateFee(uint256 gross, uint16 feeBps) private pure returns (uint256) {
        return (gross / 10_000) * feeBps + ((gross % 10_000) * feeBps) / 10_000;
    }
}

/// @notice Foundry script entrypoint for an isolated local Anvil integration run.
contract AnvilFeeSplitIntegrationScript {
    VmAnvilScript private constant vm =
        VmAnvilScript(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 private constant ANVIL_BROADCASTER_PRIVATE_KEY =
        0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    uint256 private constant QUOTE_SIGNER_PRIVATE_KEY = 0xA11CE;
    uint256 private constant BUYER_PRIVATE_KEY = 0xB0B;
    uint256 private constant GROSS = 1_000_009;
    uint16 private constant FEE_BPS = 500;

    address private constant SELLER = address(0x515E11);
    address private constant FEE_RECIPIENT = address(0xFEE123);
    address private constant PAUSE_GUARDIAN = address(0x6A4D1A);

    function run() external {
        require(block.chainid == 31_337, "run only on local Anvil chain ID 31337");
        address quoteSigner = vm.addr(QUOTE_SIGNER_PRIVATE_KEY);
        address buyer = vm.addr(BUYER_PRIVATE_KEY);

        vm.startBroadcast(ANVIL_BROADCASTER_PRIVATE_KEY);
        MockEip3009USDC token = new MockEip3009USDC("USDC");
        NetthouseFeeSplitter splitter =
            new NetthouseFeeSplitter(address(token), quoteSigner, FEE_RECIPIENT, PAUSE_GUARDIAN);
        AnvilFeeSplitIntegrationRunner runner =
            new AnvilFeeSplitIntegrationRunner(token, splitter, buyer, SELLER, FEE_RECIPIENT);
        token.mint(buyer, GROSS * 2);

        AnvilFeeSplitIntegrationRunner.SignedCase memory successfulCase =
            _signedCase(token, splitter, buyer, FEE_BPS, keccak256("anvil-success"));
        AnvilFeeSplitIntegrationRunner.SignedCase memory sellerFailureCase =
            _signedCase(token, splitter, buyer, FEE_BPS, keccak256("anvil-seller-failure"));
        AnvilFeeSplitIntegrationRunner.SignedCase memory feeFailureCase =
            _signedCase(token, splitter, buyer, FEE_BPS, keccak256("anvil-fee-failure"));

        runner.run(successfulCase, sellerFailureCase, feeFailureCase);
        vm.stopBroadcast();
    }

    function _signedCase(
        MockEip3009USDC token,
        NetthouseFeeSplitter splitter,
        address buyer,
        uint16 feeBps,
        bytes32 salt
    ) private returns (AnvilFeeSplitIntegrationRunner.SignedCase memory testCase) {
        testCase.quote = NetthouseFeeSplitter.FeeQuote({
                seller: SELLER,
                feeRecipient: FEE_RECIPIENT,
                feeBps: feeBps,
                gross: GROSS,
                token: address(token),
                chainId: block.chainid,
                splitter: address(splitter),
                resourceHash: keccak256("GET /market-data"),
                policyHash: keccak256("pro-v1"),
                expiry: uint64(block.timestamp + 3_600),
                salt: salt
            });

        bytes32 quoteId = splitter.quoteDigest(testCase.quote);
        testCase.authorization = NetthouseFeeSplitter.ReceiveAuthorization({
            from: buyer,
            to: address(splitter),
            value: GROSS,
            validAfter: 0,
            validBefore: uint256(testCase.quote.expiry) - 1,
            nonce: quoteId
        });

        (uint8 quoteV, bytes32 quoteR, bytes32 quoteS) = vm.sign(QUOTE_SIGNER_PRIVATE_KEY, quoteId);
        testCase.quoteSignature = abi.encodePacked(quoteR, quoteS, quoteV);

        bytes32 authorizationDigest = token.authorizationDigest(
            testCase.authorization.from,
            testCase.authorization.to,
            testCase.authorization.value,
            testCase.authorization.validAfter,
            testCase.authorization.validBefore,
            testCase.authorization.nonce
        );
        (uint8 buyerV, bytes32 buyerR, bytes32 buyerS) =
            vm.sign(BUYER_PRIVATE_KEY, authorizationDigest);
        testCase.buyerSignature = abi.encodePacked(buyerR, buyerS, buyerV);
    }
}
