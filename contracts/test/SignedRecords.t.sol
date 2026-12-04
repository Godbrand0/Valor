// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import "../src/ValorGameRecord.sol";
import "../src/ValorRewardPool.sol";

contract MockGToken3 {
    mapping(address => uint256) public balanceOf;
    function mint(address to, uint256 amount) external { balanceOf[to] += amount; }
    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// Signed records: the backend signs, anyone submits, each lands once.
contract SignedRecordsTest is Test {
    ValorGameRecord record;
    ValorRewardPool pool;
    MockGToken3 gToken;

    uint256 backendKey = 0xB0B;
    address backend;
    address owner = makeAddr("owner");
    address player = makeAddr("player");
    address stranger = makeAddr("stranger");
    uint256 deadline;

    function setUp() public {
        backend = vm.addr(backendKey);
        record = ValorGameRecord(address(new ERC1967Proxy(
            address(new ValorGameRecord()),
            abi.encodeCall(ValorGameRecord.initialize, (backend, owner))
        )));
        gToken = new MockGToken3();
        pool = ValorRewardPool(address(new ERC1967Proxy(
            address(new ValorRewardPool()),
            abi.encodeCall(ValorRewardPool.initialize, (address(gToken), backend, owner))
        )));
        gToken.mint(address(pool), 10_000e18);
        deadline = block.timestamp + 7 days;
    }

    function _sign(uint256 key, bytes32 domain, bytes32 structHash) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
        return abi.encodePacked(r, s, v);
    }

    function _battleSig(uint256 key, bytes32 id, uint256 dl) internal view returns (bytes memory) {
        return _sign(key, record.domainSeparator(), keccak256(abi.encode(
            record.BATTLE_TYPEHASH(), id, player, address(0), uint8(10), uint8(0), true, dl
        )));
    }

    // ── GameRecord ──

    function test_PlayerSendsSignedBattle_SameEvent() public {
        bytes32 id = bytes32(uint256(7));
        bytes memory sig = _battleSig(backendKey, id, deadline);
        vm.expectEmit(true, true, true, true, address(record));
        emit ValorGameRecord.BattleRecorded(id, player, address(0), 10, 0, true, block.timestamp);
        vm.prank(player);
        record.recordBattleSigned(id, player, address(0), 10, 0, true, deadline, sig);
        assertTrue(record.isRecorded(record.BATTLE_TYPEHASH(), id));
    }

    function test_AnyoneCanSubmit_ButOnlyOnce() public {
        bytes32 id = bytes32(uint256(8));
        bytes memory sig = _battleSig(backendKey, id, deadline);
        vm.prank(stranger); // e.g. the relay falling back
        record.recordBattleSigned(id, player, address(0), 10, 0, true, deadline, sig);
        vm.prank(player);
        vm.expectRevert(ValorGameRecord.AlreadyRecorded.selector);
        record.recordBattleSigned(id, player, address(0), 10, 0, true, deadline, sig);
    }

    function test_WrongSignerRejected() public {
        bytes32 id = bytes32(uint256(9));
        bytes memory sig = _battleSig(0xBAD, id, deadline);
        vm.prank(player);
        vm.expectRevert(ValorGameRecord.InvalidRecordSignature.selector);
        record.recordBattleSigned(id, player, address(0), 10, 0, true, deadline, sig);
    }

    function test_TamperedFieldsRejected() public {
        bytes32 id = bytes32(uint256(10));
        bytes memory sig = _battleSig(backendKey, id, deadline);
        vm.prank(player);
        vm.expectRevert(ValorGameRecord.InvalidRecordSignature.selector);
        record.recordBattleSigned(id, player, address(0), 99, 0, true, deadline, sig); // xp changed
    }

    function test_ExpiredRejected() public {
        bytes32 id = bytes32(uint256(11));
        bytes memory sig = _battleSig(backendKey, id, deadline);
        vm.warp(deadline + 1);
        vm.prank(player);
        vm.expectRevert(ValorGameRecord.RecordExpired.selector);
        record.recordBattleSigned(id, player, address(0), 10, 0, true, deadline, sig);
    }

    function test_SignedCharacter_AttemptRankVerification() public {
        bytes32 id = keccak256("character");
        bytes memory sig = _sign(backendKey, record.domainSeparator(), keccak256(abi.encode(
            record.CHARACTER_TYPEHASH(), id, player, keccak256("Phantom"), keccak256("Ghost"), deadline
        )));
        vm.expectEmit(true, false, false, true, address(record));
        emit ValorGameRecord.CharacterClaimed(player, "Phantom", "Ghost", block.timestamp);
        vm.prank(player);
        record.claimCharacterSigned(id, player, "Phantom", "Ghost", deadline, sig);

        sig = _sign(backendKey, record.domainSeparator(), keccak256(abi.encode(
            record.ATTEMPT_TYPEHASH(), id, player, keccak256("endless"), deadline
        )));
        vm.expectEmit(true, true, false, true, address(record));
        emit ValorGameRecord.AttemptStarted(id, player, "endless", block.timestamp);
        vm.prank(player);
        record.recordAttemptSigned(id, player, "endless", deadline, sig); // same id, different kind: allowed

        sig = _sign(backendKey, record.domainSeparator(), keccak256(abi.encode(
            record.RANKUP_TYPEHASH(), id, player, keccak256("Gold"), deadline
        )));
        vm.prank(player);
        record.recordRankUpSigned(id, player, "Gold", deadline, sig);

        sig = _sign(backendKey, record.domainSeparator(), keccak256(abi.encode(
            record.VERIFICATION_TYPEHASH(), id, player, deadline
        )));
        vm.prank(player);
        record.recordVerificationSigned(id, player, deadline, sig);
    }

    function test_OldBackendFunctionsUnchanged() public {
        vm.prank(backend);
        record.recordBattle(bytes32(uint256(1)), player, address(0), 10, 0, true);
        vm.prank(player);
        vm.expectRevert(ValorGameRecord.OnlyBackend.selector);
        record.recordBattle(bytes32(uint256(1)), player, address(0), 10, 0, true);
    }

    // ── RewardPool ──

    function _rewardSig(uint256 key, uint256 amount, bytes32 ref, uint256 dl) internal view returns (bytes memory) {
        return _sign(key, pool.domainSeparator(), keccak256(abi.encode(pool.REWARD_TYPEHASH(), player, amount, ref, dl)));
    }

    function test_PlayerClaimsSignedReward() public {
        bytes32 ref = keccak256("first_clear:p:1");
        bytes memory sig = _rewardSig(backendKey, 10e18, ref, deadline);
        vm.expectEmit(true, false, true, true, address(pool));
        emit ValorRewardPool.BountyDistributed(player, 10e18, ref);
        vm.prank(player);
        pool.claimReward(player, 10e18, ref, deadline, sig);
        assertEq(gToken.balanceOf(player), 10e18);
        assertTrue(pool.rewardRefUsed(ref));
    }

    function test_StrangerSubmitting_StillPaysPlayer() public {
        bytes32 ref = keccak256("r2");
        bytes memory sig = _rewardSig(backendKey, 5e18, ref, deadline);
        vm.prank(stranger);
        pool.claimReward(player, 5e18, ref, deadline, sig);
        assertEq(gToken.balanceOf(player), 5e18);
        assertEq(gToken.balanceOf(stranger), 0);
    }

    function test_RewardRefSharedWithRelayPath() public {
        bytes32 ref = keccak256("r3");
        vm.prank(backend);
        pool.distributeReward(player, 5e18, ref);
        bytes memory sig = _rewardSig(backendKey, 5e18, ref, deadline);
        vm.prank(player);
        vm.expectRevert(ValorRewardPool.RefAlreadyUsed.selector);
        pool.claimReward(player, 5e18, ref, deadline, sig);
    }

    function test_RewardTamperAndWrongSignerRejected() public {
        bytes32 ref = keccak256("r4");
        bytes memory sig = _rewardSig(backendKey, 5e18, ref, deadline);
        vm.prank(player);
        vm.expectRevert(ValorRewardPool.InvalidRewardSignature.selector);
        pool.claimReward(player, 500e18, ref, deadline, sig); // amount raised
        sig = _rewardSig(0xBAD, 5e18, ref, deadline);
        vm.prank(player);
        vm.expectRevert(ValorRewardPool.InvalidRewardSignature.selector);
        pool.claimReward(player, 5e18, ref, deadline, sig);
    }

    function test_RewardExpiredRejected() public {
        bytes32 ref = keccak256("r5");
        bytes memory sig = _rewardSig(backendKey, 5e18, ref, deadline);
        vm.warp(deadline + 1);
        vm.prank(player);
        vm.expectRevert(ValorRewardPool.RewardExpired.selector);
        pool.claimReward(player, 5e18, ref, deadline, sig);
    }
}
