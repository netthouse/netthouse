// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { NetthouseFeeSplitter } from "../src/NetthouseFeeSplitter.sol";
import { MockEip3009USDC } from "../test/MockEip3009USDC.sol";

interface VmAnvilProductionConfigScript {
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
}

/// @notice Local-only constructor smoke test for the proposed public Production role addresses.
/// @dev Deploys a test-only mock token. Never use this script or mock token on a public chain.
contract AnvilProductionConfigCheckScript {
    VmAnvilProductionConfigScript private constant vm =
        VmAnvilProductionConfigScript(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 private constant ANVIL_BROADCASTER_PRIVATE_KEY =
        0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;

    address private constant SELLER = 0xdfDBEa4286001cc3D234eAa2117b9036a8D4Ca3a;
    address private constant TREASURY = 0xD4Df4b9106D6f61555ecDC757afA83dc099A4Eaa;
    address private constant QUOTE_SIGNER = 0x48822a5eA14978e97FDa8dAc7C80b13e85784F94;
    address private constant RELAYER = 0x9695aF9a92C65a2746b4d3480f28d7E67794e577;
    address private constant PAUSE_GUARDIAN = 0x85fFA89Bb98eFfDd1Dd2D71a7DA4C89b47A2DD08;

    function run() external {
        require(block.chainid == 31_337, "local Anvil chain ID 31337 only");
        require(
            SELLER != TREASURY && SELLER != QUOTE_SIGNER && SELLER != RELAYER
                && SELLER != PAUSE_GUARDIAN && TREASURY != QUOTE_SIGNER && TREASURY != RELAYER
                && TREASURY != PAUSE_GUARDIAN && QUOTE_SIGNER != RELAYER
                && QUOTE_SIGNER != PAUSE_GUARDIAN && RELAYER != PAUSE_GUARDIAN,
            "role addresses must be distinct"
        );

        vm.startBroadcast(ANVIL_BROADCASTER_PRIVATE_KEY);
        MockEip3009USDC mockUsdc = new MockEip3009USDC("USD Coin");
        NetthouseFeeSplitter splitter =
            new NetthouseFeeSplitter(address(mockUsdc), QUOTE_SIGNER, TREASURY, PAUSE_GUARDIAN);

        require(address(splitter.usdc()) == address(mockUsdc), "wrong local test token");
        require(splitter.quoteSigner() == QUOTE_SIGNER, "quote signer constructor mismatch");
        require(splitter.feeRecipient() == TREASURY, "treasury constructor mismatch");
        require(splitter.pauseGuardian() == PAUSE_GUARDIAN, "pause guardian constructor mismatch");
        require(!splitter.paused(), "new splitter unexpectedly paused");
        vm.stopBroadcast();
    }
}
