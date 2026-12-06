// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/ValorGameRecord.sol";
import "../src/ValorRewardPool.sol";

interface IERC20Bal { function balanceOf(address) external view returns (uint256); }

/// Rehearses the signed-records upgrade against live Celo state, acting as the
/// owner Safe. Skipped unless FORK_CELO=1:
///   FORK_CELO=1 forge test --match-contract SignedRecordsForkTest --fork-url https://forno.celo.org
contract SignedRecordsForkTest is Test {
    address constant GAME_RECORD  = 0xd4ec6dB553E206cdf741448F94bD3B02D81c8571;
    address constant POOL_MAIN    = 0x12a3f711A55f4dB0e9AF26C7429cc5018401F1f4;
    address constant POOL_ENDLESS = 0xd44D31645e3abBDc48a6Fc5E6E1bCd894db77Ba0;
    address constant G_TOKEN      = 0x62B8B11039FcfE5aB0C56E502b1C372A3d2a9c7A;
    address constant RELAY        = 0x65D25f54Cf80761b2D018Ad10800921FCE8303Bf;

    function test_UpgradeLiveProxiesAndUseSignedRecords() public {
        if (!vm.envOr("FORK_CELO", false)) return;

        ValorGameRecord record = ValorGameRecord(GAME_RECORD);
        ValorRewardPool main = ValorRewardPool(POOL_MAIN);
        address safe = record.owner();
        assertEq(main.owner(), safe);
        assertEq(ValorRewardPool(POOL_ENDLESS).owner(), safe);
        uint256 mainBal = main.poolBalance();

        // The Safe's batch: point all three proxies at the new implementations.
        address recordImpl = address(new ValorGameRecord());
        address poolImpl = address(new ValorRewardPool());
        vm.startPrank(safe);
        record.upgradeToAndCall(recordImpl, "");
        main.upgradeToAndCall(poolImpl, "");
        ValorRewardPool(POOL_ENDLESS).upgradeToAndCall(poolImpl, "");
        vm.stopPrank();

        // Existing state survives the upgrade.
        assertEq(record.backendSigner(), RELAY);
        assertEq(main.backendSigner(), RELAY);
        assertEq(address(main.gToken()), G_TOKEN);
        assertEq(main.poolBalance(), mainBal);

        // Old relay path still works.
        vm.prank(RELAY);
        record.recordBattle(keccak256("fork-old"), address(0xBEEF), address(0), 10, 0, true);

        // Swap in a test signer (fork only) and send signed records from a player.
        uint256 key = 0xA11CE;
        vm.prank(safe);
        record.setBackendSigner(vm.addr(key));
        vm.prank(safe);
        main.setBackendSigner(vm.addr(key));

        address player = makeAddr("forkPlayer");
        uint256 deadline = block.timestamp + 7 days;
        bytes32 id = keccak256("fork-battle");
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", record.domainSeparator(), keccak256(abi.encode(
            record.BATTLE_TYPEHASH(), id, player, address(0), uint8(10), uint8(0), true, deadline
        ))));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        vm.prank(player);
        record.recordBattleSigned(id, player, address(0), 10, 0, true, deadline, abi.encodePacked(r, s, v));
        assertTrue(record.isRecorded(record.BATTLE_TYPEHASH(), id));

        if (mainBal >= 10e18) {
            bytes32 ref = keccak256("fork-reward");
            digest = keccak256(abi.encodePacked("\x19\x01", main.domainSeparator(),
                keccak256(abi.encode(main.REWARD_TYPEHASH(), player, uint256(10e18), ref, deadline))));
            (v, r, s) = vm.sign(key, digest);
            vm.prank(player);
            main.claimReward(player, 10e18, ref, deadline, abi.encodePacked(r, s, v));
            assertEq(IERC20Bal(G_TOKEN).balanceOf(player), 10e18);
        }
    }

    /// Digest vectors the API's Rust signer is unit-tested against (chain.rs signed_tests).
    function test_DigestVectorsForApi() public {
        if (!vm.envOr("FORK_CELO", false)) return;
        ValorGameRecord record = ValorGameRecord(GAME_RECORD);
        ValorRewardPool main = ValorRewardPool(POOL_MAIN);
        address safe = record.owner();
        address recordImpl = address(new ValorGameRecord());
        address poolImpl = address(new ValorRewardPool());
        vm.startPrank(safe);
        record.upgradeToAndCall(recordImpl, "");
        main.upgradeToAndCall(poolImpl, "");
        vm.stopPrank();

        address player = address(0xaa);
        bytes32 battle = keccak256(abi.encodePacked("\x19\x01", record.domainSeparator(), keccak256(abi.encode(
            record.BATTLE_TYPEHASH(), keccak256("vector-battle"), player, address(0), uint8(10), uint8(0), true, uint256(2_000_000_000)
        ))));
        bytes32 reward = keccak256(abi.encodePacked("\x19\x01", main.domainSeparator(), keccak256(abi.encode(
            main.REWARD_TYPEHASH(), player, uint256(10e18), keccak256("vector-reward"), uint256(2_000_000_000)
        ))));
        console.log("BATTLE_VECTOR");
        console.logBytes32(battle);
        console.log("REWARD_VECTOR");
        console.logBytes32(reward);
    }
}
