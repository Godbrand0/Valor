// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import "../src/ValorRewardPool.sol";

contract MockPermitG is ERC20, ERC20Permit {
    constructor() ERC20("GoodDollar", "G$") ERC20Permit("GoodDollar") {}
    function mint(address to, uint256 a) external { _mint(to, a); }
    function transferAndCall(address, uint256, bytes calldata) external pure returns (bool) { return false; }
}

/// Players move their own G$ through the pool: the transaction is theirs.
contract PlayerPaymentsTest is Test {
    ValorRewardPool pool;
    MockPermitG g;
    address owner = makeAddr("owner");
    address backend = makeAddr("backend");
    address treasury = makeAddr("treasury");
    address external_ = makeAddr("external");
    address stranger = makeAddr("stranger");
    uint256 playerKey = 0xA11CE;
    address player;

    function setUp() public {
        player = vm.addr(playerKey);
        g = new MockPermitG();
        pool = ValorRewardPool(address(new ERC1967Proxy(
            address(new ValorRewardPool()),
            abi.encodeCall(ValorRewardPool.initialize, (address(g), backend, owner))
        )));
        g.mint(player, 1000e18);
    }

    function _permit(uint256 value, uint256 deadline) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 structHash = keccak256(abi.encode(
            keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
            player, address(pool), value, g.nonces(player), deadline
        ));
        return vm.sign(playerKey, keccak256(abi.encodePacked("\x19\x01", g.DOMAIN_SEPARATOR(), structHash)));
    }

    function test_DuelStakeFromPlayersOwnWallet() public {
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit(100e18, dl);
        vm.expectEmit(true, true, true, true, address(pool));
        emit ValorRewardPool.PlayerPayment(player, address(pool), 100e18, address(0), 0, keccak256("stake1"));
        vm.prank(player);
        pool.payWithPermit(address(pool), 100e18, address(0), 0, keccak256("stake1"), 100e18, dl, v, r, s);
        assertEq(g.balanceOf(address(pool)), 100e18);
        assertEq(g.balanceOf(player), 900e18);
    }

    function test_WithdrawalWithFee() public {
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit(100e18, dl);
        vm.prank(player);
        pool.payWithPermit(external_, 80e18, treasury, 20e18, keccak256("w1"), 100e18, dl, v, r, s);
        assertEq(g.balanceOf(external_), 80e18);
        assertEq(g.balanceOf(treasury), 20e18);
        assertEq(g.balanceOf(player), 900e18);
    }

    function test_RearmSessionSpendsFromCap() public {
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit(50e18, dl);
        vm.prank(player);
        pool.payWithPermit(address(pool), 5e18, address(0), 0, keccak256("rearm1"), 50e18, dl, v, r, s);
        vm.prank(player);
        pool.pay(address(pool), 3e18, address(0), 0, keccak256("rearm2")); // no new signature
        assertEq(g.balanceOf(address(pool)), 8e18);
        assertEq(g.allowance(player, address(pool)), 42e18);
    }

    function test_BackendFallbackUsesTheSamePermit_OnlyBackend() public {
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit(100e18, dl);
        vm.prank(stranger);
        vm.expectRevert(ValorRewardPool.OnlyBackend.selector);
        pool.payFor(player, address(pool), 100e18, address(0), 0, keccak256("s"), 100e18, dl, v, r, s);
        vm.prank(backend);
        pool.payFor(player, address(pool), 100e18, address(0), 0, keccak256("s"), 100e18, dl, v, r, s);
        assertEq(g.balanceOf(address(pool)), 100e18);
    }

    function test_SamePaymentCanNeverBeTakenTwice() public {
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit(200e18, dl);
        vm.prank(player);
        pool.payWithPermit(address(pool), 100e18, address(0), 0, keccak256("x"), 200e18, dl, v, r, s);
        // The relay fallback racing the player's own send cannot take it again.
        vm.prank(backend);
        vm.expectRevert(ValorRewardPool.PaymentRefUsed.selector);
        pool.payFor(player, address(pool), 100e18, address(0), 0, keccak256("x"), 0, 0, 0, 0, 0);
        assertEq(g.balanceOf(player), 900e18);
    }

    function test_PermitAlreadySubmittedStillPays() public {
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit(100e18, dl);
        g.permit(player, address(pool), 100e18, dl, v, r, s); // someone front-runs the permit
        vm.prank(player);
        pool.payWithPermit(address(pool), 100e18, address(0), 0, keccak256("f"), 100e18, dl, v, r, s);
        assertEq(g.balanceOf(address(pool)), 100e18);
    }

    function test_NobodyCanSpendAnotherPlayersAllowance() public {
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit(50e18, dl);
        g.permit(player, address(pool), 50e18, dl, v, r, s);
        // `pay` only ever moves the CALLER's G$; the stranger has none to move.
        vm.prank(stranger);
        vm.expectRevert();
        pool.pay(stranger, 50e18, address(0), 0, keccak256("steal"));
        assertEq(g.balanceOf(player), 1000e18);
    }
}
