// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IEip3009USDC {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;

    function transfer(address to, uint256 value) external returns (bool);
}

/// @notice Atomically receives an EIP-3009 authorization and splits USDC between seller and treasury.
/// @dev Immutable configuration; pauseGuardian can only stop settlements, not change payment policy.
contract NetthouseFeeSplitter {
    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint16 public constant MAX_FEE_BPS = 1_000;

    bytes32 public constant FEE_QUOTE_TYPEHASH = keccak256(
        "FeeQuote(address seller,address feeRecipient,uint16 feeBps,uint256 gross,address token,uint256 chainId,address splitter,bytes32 resourceHash,bytes32 policyHash,uint64 expiry,bytes32 salt)"
    );
    bytes32 private constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 private constant NAME_HASH = keccak256("Netthouse Fee Splitter");
    bytes32 private constant VERSION_HASH = keccak256("1");
    uint256 private constant SECP256K1_HALF_ORDER =
        0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    struct FeeQuote {
        address seller;
        address feeRecipient;
        uint16 feeBps;
        uint256 gross;
        address token;
        uint256 chainId;
        address splitter;
        bytes32 resourceHash;
        bytes32 policyHash;
        uint64 expiry;
        bytes32 salt;
    }

    struct ReceiveAuthorization {
        address from;
        address to;
        uint256 value;
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
    }

    IEip3009USDC public immutable usdc;
    address public immutable quoteSigner;
    address public immutable feeRecipient;
    address public immutable pauseGuardian;

    bool public paused;
    uint256 private _lock = 1;

    error ZeroAddress();
    error InvalidToken();
    error InvalidFeeRecipient();
    error WrongChain();
    error WrongSplitter();
    error WrongToken();
    error FeeRecipientMismatch();
    error InvalidSeller();
    error InvalidAmount();
    error FeeCapExceeded();
    error InvalidQuoteSalt();
    error QuoteExpired();
    error InvalidAuthorizationRecipient();
    error AuthorizationAmountMismatch();
    error AuthorizationWindowInvalid();
    error AuthorizationNotYetValid();
    error AuthorizationExpired();
    error AuthorizationExceedsQuoteExpiry();
    error QuoteNonceMismatch();
    error InvalidSignatureLength();
    error InvalidSignature();
    error InvalidQuoteSignature();
    error TokenTransferFailed(address to, uint256 amount);
    error NotPauseGuardian();
    error ContractPaused();
    error ReentrantCall();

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
    event EmergencyPaused(address indexed guardian);

    constructor(
        address usdc_,
        address quoteSigner_,
        address feeRecipient_,
        address pauseGuardian_
    ) {
        if (
            usdc_ == address(0) || quoteSigner_ == address(0) || feeRecipient_ == address(0)
                || pauseGuardian_ == address(0)
        ) revert ZeroAddress();
        if (feeRecipient_ == address(this)) revert InvalidFeeRecipient();
        if (usdc_.code.length == 0) revert InvalidToken();

        usdc = IEip3009USDC(usdc_);
        quoteSigner = quoteSigner_;
        feeRecipient = feeRecipient_;
        pauseGuardian = pauseGuardian_;
    }

    modifier whenNotPaused() {
        if (paused) revert ContractPaused();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert ReentrantCall();
        _lock = 2;
        _;
        _lock = 1;
    }

    /// @notice Permanently pauses new settlements. Recovery requires deploying a new instance.
    function pause() external {
        if (msg.sender != pauseGuardian) revert NotPauseGuardian();
        if (paused) revert ContractPaused();
        paused = true;
        emit EmergencyPaused(msg.sender);
    }

    /// @notice Returns the full EIP-712 digest used as the buyer authorization nonce.
    function quoteDigest(FeeQuote calldata quote) public view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                FEE_QUOTE_TYPEHASH,
                quote.seller,
                quote.feeRecipient,
                quote.feeBps,
                quote.gross,
                quote.token,
                quote.chainId,
                quote.splitter,
                quote.resourceHash,
                quote.policyHash,
                quote.expiry,
                quote.salt
            )
        );
        bytes32 domainSeparator = keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH, NAME_HASH, VERSION_HASH, block.chainid, address(this)
            )
        );
        return keccak256(abi.encodePacked(bytes2(0x1901), domainSeparator, structHash));
    }

    /// @notice Settles one signed quote in a single transaction; any failed transfer reverts all state.
    function splitAndSettle(
        FeeQuote calldata quote,
        ReceiveAuthorization calldata authorization,
        bytes calldata quoteSignature,
        bytes calldata buyerSignature
    ) external nonReentrant whenNotPaused returns (bytes32 quoteId) {
        _validateQuoteAndAuthorization(quote, authorization);

        quoteId = quoteDigest(quote);
        (uint8 quoteV, bytes32 quoteR, bytes32 quoteS) = _splitSignature(quoteSignature);
        if (ecrecover(quoteId, quoteV, quoteR, quoteS) != quoteSigner) {
            revert InvalidQuoteSignature();
        }

        uint256 fee = _calculateFee(quote.gross, quote.feeBps);
        uint256 sellerNet = quote.gross - fee;

        _receiveAuthorization(authorization, buyerSignature);

        _safeTransfer(quote.seller, sellerNet);
        if (fee != 0) _safeTransfer(feeRecipient, fee);

        _emitPaymentSplit(quote, authorization.from, quoteId, fee, sellerNet);
    }

    function _emitPaymentSplit(
        FeeQuote calldata quote,
        address payer,
        bytes32 quoteId,
        uint256 fee,
        uint256 sellerNet
    ) internal {
        emit PaymentSplit(
            payer,
            quote.seller,
            feeRecipient,
            address(usdc),
            quote.gross,
            fee,
            sellerNet,
            quoteId,
            quote.resourceHash,
            quote.policyHash
        );
    }

    function _validateQuoteAndAuthorization(
        FeeQuote calldata quote,
        ReceiveAuthorization calldata authorization
    ) internal view {
        if (quote.chainId != block.chainid) revert WrongChain();
        if (quote.splitter != address(this)) revert WrongSplitter();
        if (quote.token != address(usdc)) revert WrongToken();
        if (quote.feeRecipient != feeRecipient) revert FeeRecipientMismatch();
        if (
            quote.seller == address(0) || quote.seller == feeRecipient
                || quote.seller == address(this)
        ) revert InvalidSeller();
        if (quote.gross == 0) revert InvalidAmount();
        if (quote.feeBps > MAX_FEE_BPS) revert FeeCapExceeded();
        if (quote.salt == bytes32(0)) revert InvalidQuoteSalt();
        if (block.timestamp >= quote.expiry) revert QuoteExpired();

        if (authorization.from == address(0) || authorization.to != address(this)) {
            revert InvalidAuthorizationRecipient();
        }
        if (authorization.value != quote.gross) revert AuthorizationAmountMismatch();
        if (authorization.nonce != quoteDigest(quote)) revert QuoteNonceMismatch();
        if (authorization.validBefore <= authorization.validAfter) {
            revert AuthorizationWindowInvalid();
        }
        if (block.timestamp <= authorization.validAfter) revert AuthorizationNotYetValid();
        if (block.timestamp >= authorization.validBefore) revert AuthorizationExpired();
        if (authorization.validBefore > quote.expiry) revert AuthorizationExceedsQuoteExpiry();
    }

    function _receiveAuthorization(
        ReceiveAuthorization calldata authorization,
        bytes calldata buyerSignature
    ) internal {
        (uint8 v, bytes32 r, bytes32 s) = _splitSignature(buyerSignature);
        usdc.receiveWithAuthorization(
            authorization.from,
            address(this),
            authorization.value,
            authorization.validAfter,
            authorization.validBefore,
            authorization.nonce,
            v,
            r,
            s
        );
    }

    function _calculateFee(uint256 gross, uint16 feeBps) internal pure returns (uint256) {
        // Equivalent to floor(gross * feeBps / BPS_DENOMINATOR), without overflowing the product.
        return
            (gross / BPS_DENOMINATOR) * feeBps + ((gross % BPS_DENOMINATOR) * feeBps)
                / BPS_DENOMINATOR;
    }

    function _safeTransfer(address to, uint256 amount) internal {
        (bool success, bytes memory returnData) =
            address(usdc).call(abi.encodeWithSelector(IEip3009USDC.transfer.selector, to, amount));
        if (!success) revert TokenTransferFailed(to, amount);
        if (returnData.length != 0) {
            if (returnData.length < 32) revert TokenTransferFailed(to, amount);
            uint256 result;
            assembly {
                result := mload(add(returnData, 32))
            }
            if (result != 1) revert TokenTransferFailed(to, amount);
        }
    }

    function _splitSignature(bytes calldata signature)
        internal
        pure
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        if (signature.length != 65) revert InvalidSignatureLength();
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if ((v != 27 && v != 28) || uint256(s) > SECP256K1_HALF_ORDER) revert InvalidSignature();
    }
}
