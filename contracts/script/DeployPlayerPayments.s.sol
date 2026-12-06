// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Script.sol";
import "../src/ValorRewardPool.sol";

/// @notice Deploys the ValorRewardPool implementation with player payments
///         (pay / payWithPermit / payFor). Implementation only: the Safe
///         0x08e684eb… points the MAIN pool proxy at it (and, to keep one
///         implementation for both, the Endless pool too):
///
///           PoolMain     0x12a3f711A55f4dB0e9AF26C7429cc5018401F1f4.upgradeToAndCall(<impl>, 0x)
///           PoolEndless  0xd44D31645e3abBDc48a6Fc5E6E1bCd894db77Ba0.upgradeToAndCall(<impl>, 0x)
///
///         Storage: appends `paymentRefUsed` (slot 4) after `rewardRefUsed`.
///
/// Run (simulate first, then add --broadcast --verify):
///   forge script script/DeployPlayerPayments.s.sol --rpc-url $CELO_RPC_URL
contract DeployPlayerPayments is Script {
    function run() external {
        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        vm.startBroadcast(deployerKey);
        ValorRewardPool poolImpl = new ValorRewardPool();
        vm.stopBroadcast();
        console.log("RewardPool impl: %s", address(poolImpl));
    }
}
