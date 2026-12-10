// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { NetthouseFeeSplitter } from "../src/NetthouseFeeSplitter.sol";
import { MockEip3009USDC } from "./MockEip3009USDC.sol";

interface Vm {
    function warp(uint256 newTimestamp) external;
    function addr(uint256 privateKey) external returns (address);
    function sign(uint256 privateKey, bytes32 digest)
        external
        returns (uint8 v, bytes32 r, bytes32 s);
    function expectRevert(bytes4 revertData) external;
    function expectRevert(bytes calldata revertData) external;
    function expectEmit(
        bool checkTopic1,
        bool checkTopic2,
        bool checkTopic3,
        bool checkData,
        address emitter
    ) external;
    function prank(address msgSender) external;
}

contract SelfFeeRecipientSplitterDeployer {
    function deploy(address token, address quoteSigner, address pauseGuardian)
        external
        returns (NetthouseFeeSplitter)
    {
        address predictedSplitter = address(
            uint160(
                uint256(
                    keccak256(
                        abi.encodePacked(bytes1(0xd6), bytes1(0x94), address(this), bytes1(0x01))
                    )
                )
            )
        );
        return new NetthouseFeeSplitter(token, quoteSigner, predictedSplitter, pauseGuardian);
    }
}

contract NetthouseFeeSplitterTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 private constant QUOTE_SIGNER_PK = 0xA11CE;
    uint256 private constant BUYER_PK = 0xB0B;
    uint256 private constant OTHER_PK = 0xCAFE;
    uint256 private constant SECP256K1_ORDER =
        0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    uint256 private constant TEST_START = 1_800_000_000;

    address private quoteSigner;
    address private buyer;
    address private seller;
    address private feeRecipient;
    address private guardian;

    MockEip3009USDC private token;
    NetthouseFeeSplitter private splitter;
    uint256 private quoteCounter;

    event PaymentSplit(
        address indexed payer,
        address indexed seller,
        address indexed feeRecipient,
        address token,
        uint256 gross,
        uint256 fee,
        uint256 sellerNet,
        bytes32 quoteId,
        bytes32 resourceHash,
        bytes32 policyHash
    );

    function setUp() public {
        vm.warp(TEST_START);
        quoteSigner = vm.addr(QUOTE_SIGNER_PK);
        buyer = vm.addr(BUYER_PK);
        seller = address(0x515E11);
        feeRecipient = address(0xFEE123);
        guardian = address(0x6A4D1A);
        token = new MockEip3009USDC("USDC");
        splitter = new NetthouseFeeSplitter(address(token), quoteSigner, feeRecipient, guardian);
        token.mint(buyer, 2_000_000_000);
    }

    function testMockSupportsCirclePackedBytesAuthorizationOverload() public {
        address payee = address(0xBEEF);
        bytes32 nonce = keccak256("packed-signature-overload");
        uint256 amount = 123_456;
        uint256 validAfter = block.timestamp - 1;
        uint256 validBefore = block.timestamp + 300;
        bytes32 digest =
            token.authorizationDigest(buyer, payee, amount, validAfter, validBefore, nonce);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(BUYER_PK, digest);
        bytes memory signature = abi.encodePacked(r, s, v);

        vm.prank(payee);
        token.receiveWithAuthorization(
            buyer, payee, amount, validAfter, validBefore, nonce, signature
        );

        assertEq(token.balanceOf(buyer), 2_000_000_000 - amount);
        assertEq(token.balanceOf(payee), amount);
        assertTrue(token.authorizationState(buyer, nonce));
    }

    function testSplitsAtDefaultProAndEnterpriseRatesAndRoundsDown() public {
        _assertSplitAtRate(1_000, 1_000_009, 100_000);
        _assertSplitAtRate(500, 1_000_009, 50_000);
        _assertSplitAtRate(200, 1_000_009, 20_000);
        _assertSplitAtRate(200, 101, 2);
        _assertSplitAtRate(200, 1, 0);
    }

    function testFeeFormulaDoesNotOverflowAtMaximumGross() public {
        uint256 gross = type(uint256).max;
        token.mint(buyer, gross - token.balanceOf(buyer));
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(1_000, gross);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);

        uint256 expectedFee = gross / 10;
        assertEq(token.balanceOf(buyer), 0);
        assertEq(token.balanceOf(seller), gross - expectedFee);
        assertEq(token.balanceOf(feeRecipient), expectedFee);
    }

    function testEmitsExactSplitAndUsesQuoteDigestAsAuthorizationNonce() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(1_000, 1_000_001);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes32 quoteId = splitter.quoteDigest(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);
        uint256 fee = 100_000;
        uint256 sellerNet = quote.gross - fee;

        assertEq(authorization.nonce, quoteId);
        _expectSplitEvent(quote, quoteId, fee, sellerNet);

        bytes32 returnedQuoteId =
            splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);

        assertEq(returnedQuoteId, quoteId);
        assertEq(token.balanceOf(seller), sellerNet);
        assertEq(token.balanceOf(feeRecipient), fee);
        assertEq(token.balanceOf(address(splitter)), 0);
    }

    function testRejectsSplitterAsFeeRecipientInConstructor() public {
        SelfFeeRecipientSplitterDeployer deployer = new SelfFeeRecipientSplitterDeployer();

        vm.expectRevert(NetthouseFeeSplitter.InvalidFeeRecipient.selector);
        deployer.deploy(address(token), quoteSigner, guardian);
    }

    function testRejectsSplitterAsSeller() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        quote.seller = address(splitter);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        vm.expectRevert(NetthouseFeeSplitter.InvalidSeller.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);

        assertEq(token.balanceOf(buyer), 2_000_000_000);
        assertEq(token.balanceOf(address(splitter)), 0);
    }

    function _expectSplitEvent(
        NetthouseFeeSplitter.FeeQuote memory quote,
        bytes32 quoteId,
        uint256 fee,
        uint256 sellerNet
    ) internal {
        vm.expectEmit(true, true, true, true, address(splitter));
        emit PaymentSplit(
            buyer,
            seller,
            feeRecipient,
            address(token),
            quote.gross,
            fee,
            sellerNet,
            quoteId,
            quote.resourceHash,
            quote.policyHash
        );
    }

    function testRejectsAuthorizationNonceThatDoesNotEqualQuoteDigest() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        authorization.nonce = bytes32(uint256(123));
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        vm.expectRevert(NetthouseFeeSplitter.QuoteNonceMismatch.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
        assertEq(token.balanceOf(buyer), 2_000_000_000);
    }

    function testRejectsTamperedQuoteWithOriginalAuthorizationNonce() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);
        quote.seller = address(0xBADDAD);

        vm.expectRevert(NetthouseFeeSplitter.QuoteNonceMismatch.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsInvalidQuoteSigner() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, OTHER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        vm.expectRevert(NetthouseFeeSplitter.InvalidQuoteSignature.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsMalleableHighSQuoteSignature() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _makeHighSSignature(_signQuote(quote, QUOTE_SIGNER_PK));
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        vm.expectRevert(NetthouseFeeSplitter.InvalidSignature.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsMalleableHighSBuyerSignature() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature =
            _makeHighSSignature(_signAuthorization(authorization, BUYER_PK));

        vm.expectRevert(NetthouseFeeSplitter.InvalidSignature.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsWrongChain() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        quote.chainId += 1;
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        vm.expectRevert(NetthouseFeeSplitter.WrongChain.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsWrongToken() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        quote.token = address(0x1234);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        vm.expectRevert(NetthouseFeeSplitter.WrongToken.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsWrongSplitterAddress() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        quote.splitter = address(0x1234);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        vm.expectRevert(NetthouseFeeSplitter.WrongSplitter.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsWrongFeeRecipient() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        quote.feeRecipient = address(0x1234);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        vm.expectRevert(NetthouseFeeSplitter.FeeRecipientMismatch.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsFeeAboveTenPercentCap() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(1_001, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        vm.expectRevert(NetthouseFeeSplitter.FeeCapExceeded.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsQuoteWithZeroGrossOrZeroSalt() public {
        NetthouseFeeSplitter.FeeQuote memory zeroGross = _newQuote(200, 0);
        NetthouseFeeSplitter.ReceiveAuthorization memory zeroGrossAuth =
            _newAuthorization(zeroGross);
        bytes memory zeroGrossQuoteSignature = _signQuote(zeroGross, QUOTE_SIGNER_PK);
        bytes memory zeroGrossBuyerSignature = _signAuthorization(zeroGrossAuth, BUYER_PK);
        vm.expectRevert(NetthouseFeeSplitter.InvalidAmount.selector);
        splitter.splitAndSettle(
            zeroGross, zeroGrossAuth, zeroGrossQuoteSignature, zeroGrossBuyerSignature
        );

        NetthouseFeeSplitter.FeeQuote memory zeroSalt = _newQuote(200, 1);
        zeroSalt.salt = bytes32(0);
        NetthouseFeeSplitter.ReceiveAuthorization memory zeroSaltAuth = _newAuthorization(zeroSalt);
        bytes memory zeroSaltQuoteSignature = _signQuote(zeroSalt, QUOTE_SIGNER_PK);
        bytes memory zeroSaltBuyerSignature = _signAuthorization(zeroSaltAuth, BUYER_PK);
        vm.expectRevert(NetthouseFeeSplitter.InvalidQuoteSalt.selector);
        splitter.splitAndSettle(
            zeroSalt, zeroSaltAuth, zeroSaltQuoteSignature, zeroSaltBuyerSignature
        );
    }

    function testRejectsQuoteAfterExpiry() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        quote.expiry = uint64(block.timestamp + 1);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        authorization.validBefore = quote.expiry;
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);
        vm.warp(uint256(quote.expiry));

        vm.expectRevert(NetthouseFeeSplitter.QuoteExpired.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsExpiredAuthorization() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        authorization.validBefore = block.timestamp + 1;
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);
        vm.warp(authorization.validBefore);

        vm.expectRevert(NetthouseFeeSplitter.AuthorizationExpired.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsAuthorizationBeforeValidAfter() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        authorization.validAfter = block.timestamp + 1;
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        vm.expectRevert(NetthouseFeeSplitter.AuthorizationNotYetValid.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsAuthorizationAtExactValidAfterBoundary() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        authorization.validAfter = block.timestamp;
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);
        vm.warp(authorization.validAfter);

        vm.expectRevert(NetthouseFeeSplitter.AuthorizationNotYetValid.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsAuthorizationWindowBeyondQuoteExpiry() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        quote.expiry = uint64(block.timestamp + 60);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);

        vm.expectRevert(NetthouseFeeSplitter.AuthorizationExceedsQuoteExpiry.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testRejectsAuthorizationForAnotherRecipientOrAmount() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory wrongRecipient = _newAuthorization(quote);
        wrongRecipient.to = seller;
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory wrongRecipientSignature = _signAuthorization(wrongRecipient, BUYER_PK);
        vm.expectRevert(NetthouseFeeSplitter.InvalidAuthorizationRecipient.selector);
        splitter.splitAndSettle(quote, wrongRecipient, quoteSignature, wrongRecipientSignature);

        NetthouseFeeSplitter.ReceiveAuthorization memory wrongAmount = _newAuthorization(quote);
        wrongAmount.value -= 1;
        bytes memory wrongAmountSignature = _signAuthorization(wrongAmount, BUYER_PK);
        vm.expectRevert(NetthouseFeeSplitter.AuthorizationAmountMismatch.selector);
        splitter.splitAndSettle(quote, wrongAmount, quoteSignature, wrongAmountSignature);
    }

    function testRejectsReplayAfterSuccessfulSettlement() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);

        vm.expectRevert(MockEip3009USDC.AuthorizationAlreadyUsed.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testAtomicRollbackIfSellerTransferFails() public {
        _assertAtomicRollbackFor(seller);
    }

    function testAtomicRollbackIfFeeTransferFails() public {
        _assertAtomicRollbackFor(feeRecipient);
    }

    function testPauseGuardianCanStopAllFutureSettlements() public {
        vm.prank(guardian);
        splitter.pause();
        assertTrue(splitter.paused());

        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);
        vm.expectRevert(NetthouseFeeSplitter.ContractPaused.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function testOnlyPauseGuardianCanPause() public {
        vm.expectRevert(NetthouseFeeSplitter.NotPauseGuardian.selector);
        splitter.pause();
    }

    function testReentrancyAttemptDuringTransferIsRejected() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);
        bytes memory callback = abi.encodeCall(
            splitter.splitAndSettle, (quote, authorization, quoteSignature, buyerSignature)
        );
        token.setReentry(address(splitter), callback);

        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);

        assertTrue(token.reentryAttempted());
        assertFalse(token.reentrySucceeded());
        assertEq(token.balanceOf(seller), 950_000);
        assertEq(token.balanceOf(feeRecipient), 50_000);
    }

    function testRejectsBuyerSignatureFromAnotherAccount() public {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(500, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, OTHER_PK);

        vm.expectRevert(MockEip3009USDC.InvalidAuthorizationSignature.selector);
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);
    }

    function _assertSplitAtRate(uint16 feeBps, uint256 gross, uint256 expectedFee) internal {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(feeBps, gross);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        uint256 sellerBefore = token.balanceOf(seller);
        uint256 feeRecipientBefore = token.balanceOf(feeRecipient);

        splitter.splitAndSettle(
            quote,
            authorization,
            _signQuote(quote, QUOTE_SIGNER_PK),
            _signAuthorization(authorization, BUYER_PK)
        );

        assertEq(token.balanceOf(seller) - sellerBefore, gross - expectedFee);
        assertEq(token.balanceOf(feeRecipient) - feeRecipientBefore, expectedFee);
        assertEq(token.balanceOf(address(splitter)), 0);
    }

    function _assertAtomicRollbackFor(address failingRecipient) internal {
        NetthouseFeeSplitter.FeeQuote memory quote = _newQuote(1_000, 1_000_000);
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization = _newAuthorization(quote);
        bytes memory quoteSignature = _signQuote(quote, QUOTE_SIGNER_PK);
        bytes memory buyerSignature = _signAuthorization(authorization, BUYER_PK);
        uint256 buyerBefore = token.balanceOf(buyer);
        uint256 sellerBefore = token.balanceOf(seller);
        uint256 feeBefore = token.balanceOf(feeRecipient);
        token.setFailRecipient(failingRecipient);

        uint256 expectedTransferAmount = failingRecipient == seller ? 900_000 : 100_000;
        vm.expectRevert(
            abi.encodeWithSelector(
                NetthouseFeeSplitter.TokenTransferFailed.selector,
                failingRecipient,
                expectedTransferAmount
            )
        );
        splitter.splitAndSettle(quote, authorization, quoteSignature, buyerSignature);

        assertEq(token.balanceOf(buyer), buyerBefore);
        assertEq(token.balanceOf(seller), sellerBefore);
        assertEq(token.balanceOf(feeRecipient), feeBefore);
        assertEq(token.balanceOf(address(splitter)), 0);
        assertFalse(token.authorizationState(buyer, authorization.nonce));
    }

    function _newQuote(uint16 feeBps, uint256 gross)
        internal
        returns (NetthouseFeeSplitter.FeeQuote memory quote)
    {
        quoteCounter += 1;
        quote = NetthouseFeeSplitter.FeeQuote({
            seller: seller,
            feeRecipient: feeRecipient,
            feeBps: feeBps,
            gross: gross,
            token: address(token),
            chainId: block.chainid,
            splitter: address(splitter),
            resourceHash: keccak256("GET /market-data"),
            policyHash: keccak256("pro-v1"),
            expiry: uint64(block.timestamp + 3_600),
            salt: keccak256(abi.encode("test quote salt", quoteCounter))
        });
    }

    function _newAuthorization(NetthouseFeeSplitter.FeeQuote memory quote)
        internal
        view
        returns (NetthouseFeeSplitter.ReceiveAuthorization memory authorization)
    {
        authorization = NetthouseFeeSplitter.ReceiveAuthorization({
            from: buyer,
            to: address(splitter),
            value: quote.gross,
            validAfter: block.timestamp - 1,
            validBefore: block.timestamp + 1_800,
            nonce: splitter.quoteDigest(quote)
        });
    }

    function _signQuote(NetthouseFeeSplitter.FeeQuote memory quote, uint256 privateKey)
        internal
        returns (bytes memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(privateKey, splitter.quoteDigest(quote));
        return abi.encodePacked(r, s, v);
    }

    function _signAuthorization(
        NetthouseFeeSplitter.ReceiveAuthorization memory authorization,
        uint256 privateKey
    ) internal returns (bytes memory) {
        bytes32 digest = token.authorizationDigest(
            authorization.from,
            authorization.to,
            authorization.value,
            authorization.validAfter,
            authorization.validBefore,
            authorization.nonce
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(privateKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function _makeHighSSignature(bytes memory signature) internal pure returns (bytes memory) {
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := mload(add(signature, 32))
            s := mload(add(signature, 64))
            v := byte(0, mload(add(signature, 96)))
        }
        uint8 malleatedV = v == 27 ? 28 : 27;
        return abi.encodePacked(r, bytes32(SECP256K1_ORDER - uint256(s)), malleatedV);
    }

    function assertEq(uint256 actual, uint256 expected) internal pure {
        require(actual == expected, "assertEq(uint256)");
    }

    function assertEq(address actual, address expected) internal pure {
        require(actual == expected, "assertEq(address)");
    }

    function assertEq(bytes32 actual, bytes32 expected) internal pure {
        require(actual == expected, "assertEq(bytes32)");
    }

    function assertTrue(bool condition) internal pure {
        require(condition, "assertTrue");
    }

    function assertFalse(bool condition) internal pure {
        require(!condition, "assertFalse");
    }
}
