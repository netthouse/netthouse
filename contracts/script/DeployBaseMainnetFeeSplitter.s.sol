// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { NetthouseFeeSplitter } from "../src/NetthouseFeeSplitter.sol";

interface VmBaseMainnetDeploy {
    function envAddress(string calldata key) external returns (address);
    function envString(string calldata key) external returns (string memory);
    function startBroadcast(address signer) external;
    function stopBroadcast() external;
}

interface IBaseUsdcMetadata {
    function name() external view returns (string memory);
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
}

/// @notice Strictly guarded deployment preflight for the approved Base Mainnet splitter configuration.
/// @dev Uses Foundry's selected account/keystore. Running without --broadcast simulates only.
contract DeployBaseMainnetFeeSplitterScript {
    VmBaseMainnetDeploy private constant vm =
        VmBaseMainnetDeploy(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 private constant BASE_MAINNET_CHAIN_ID = 8_453;
    address private constant BASE_MAINNET_USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address private constant APPROVED_TREASURY = 0xD4Df4b9106D6f61555ecDC757afA83dc099A4Eaa;
    address private constant APPROVED_QUOTE_SIGNER = 0x48822a5eA14978e97FDa8dAc7C80b13e85784F94;
    address private constant APPROVED_PAUSE_GUARDIAN = 0x85fFA89Bb98eFfDd1Dd2D71a7DA4C89b47A2DD08;

    bytes32 private constant DEPLOY_CONFIRMATION_HASH =
        keccak256("DEPLOY_NETTHOUSE_FEE_SPLITTER_TO_BASE_MAINNET");

    event SplitterDeploymentChecked(
        address indexed deployer,
        address indexed splitter,
        address indexed usdc,
        address quoteSigner,
        address treasury,
        address pauseGuardian,
        bytes32 runtimeCodeHash
    );

    function run() external returns (address splitterAddress) {
        require(block.chainid == BASE_MAINNET_CHAIN_ID, "Base Mainnet chain ID 8453 only");
        require(
            keccak256(bytes(vm.envString("BASE_MAINNET_DEPLOYMENT_CONFIRM")))
                == DEPLOY_CONFIRMATION_HASH,
            "explicit deployment confirmation missing"
        );

        address deployer = vm.envAddress("BASE_MAINNET_DEPLOYER_ADDRESS");
        require(deployer != address(0), "deployer address is zero");
        require(deployer.code.length == 0, "deployer must be an EOA");
        require(deployer.balance > 0, "deployer needs Base ETH for deployment gas");

        address token = BASE_MAINNET_USDC;
        require(token.code.length > 0, "canonical Base USDC has no code");
        IBaseUsdcMetadata usdc = IBaseUsdcMetadata(token);
        require(
            keccak256(bytes(usdc.name())) == keccak256(bytes("USD Coin")), "unexpected USDC name"
        );
        require(
            keccak256(bytes(usdc.symbol())) == keccak256(bytes("USDC")), "unexpected USDC symbol"
        );
        require(usdc.decimals() == 6, "unexpected USDC decimals");

        address quoteSigner = vm.envAddress("X402_V2_PRODUCTION_QUOTE_SIGNER_ADDRESS");
        address treasury = vm.envAddress("X402_V2_PRODUCTION_TREASURY_ADDRESS");
        address pauseGuardian = vm.envAddress("X402_V2_PRODUCTION_PAUSE_GUARDIAN_ADDRESS");
        require(quoteSigner == APPROVED_QUOTE_SIGNER, "quote signer differs from approved address");
        require(treasury == APPROVED_TREASURY, "treasury differs from approved address");
        require(
            pauseGuardian == APPROVED_PAUSE_GUARDIAN, "pause guardian differs from approved address"
        );
        require(
            quoteSigner != treasury && quoteSigner != pauseGuardian && treasury != pauseGuardian,
            "constructor roles must be distinct"
        );

        vm.startBroadcast(deployer);
        NetthouseFeeSplitter splitter =
            new NetthouseFeeSplitter(token, quoteSigner, treasury, pauseGuardian);
        vm.stopBroadcast();

        require(address(splitter).code.length > 0, "splitter deployment produced no code");
        require(address(splitter.usdc()) == token, "splitter USDC getter mismatch");
        require(splitter.quoteSigner() == quoteSigner, "splitter quote signer mismatch");
        require(splitter.feeRecipient() == treasury, "splitter treasury mismatch");
        require(splitter.pauseGuardian() == pauseGuardian, "splitter pause guardian mismatch");
        require(!splitter.paused(), "new splitter is unexpectedly paused");

        splitterAddress = address(splitter);
        emit SplitterDeploymentChecked(
            deployer,
            splitterAddress,
            token,
            quoteSigner,
            treasury,
            pauseGuardian,
            splitterAddress.codehash
        );
    }
}
