// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Script.sol";
import "../src/ValorGameRecord.sol";
import "../src/ValorRewardPool.sol";

/// @notice Deploys the signed-records implementations (player-sent transactions).
///         Deploys ONLY the implementations. The proxies are owned by the Safe
///         0x08e684eb…, so pointing them at the new code is a Safe batch:
///
///           GameRecord   0xd4ec6dB553E206cdf741448F94bD3B02D81c8571.upgradeToAndCall(<GameRecord impl>, 0x)
///           PoolMain     0x12a3f711A55f4dB0e9AF26C7429cc5018401F1f4.upgradeToAndCall(<RewardPool impl>, 0x)
///           PoolEndless  0xd44D31645e3abBDc48a6Fc5E6E1bCd894db77Ba0.upgradeToAndCall(<RewardPool impl>, 0x)
///
///         Both pools share one implementation. Storage layout: GameRecord appends
///         one mapping after `backendSigner`; RewardPool adds no storage. Rehearsed
///         against live state in test/SignedRecordsFork.t.sol.
///
/// Run (simulate first, then add --broadcast --verify):
///   forge script script/DeploySignedRecords.s.sol --rpc-url $CELO_RPC_URL
contract DeploySignedRecords is Script {
    function run() external {
        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        vm.startBroadcast(deployerKey);
        ValorGameRecord recordImpl = new ValorGameRecord();
        ValorRewardPool poolImpl = new ValorRewardPool();
        vm.stopBroadcast();
        console.log("GameRecord impl: %s", address(recordImpl));
        console.log("RewardPool impl: %s", address(poolImpl));
    }
}
