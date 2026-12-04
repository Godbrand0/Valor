// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import "./interfaces/IGoodDollar.sol";

/// @title ValorRewardPool — Holds G$ and distributes rank-up + daily claim rewards (UUPS upgradeable)
/// @notice Backend calls distributeReward() after verifying XP milestone on-chain
contract ValorRewardPool is OwnableUpgradeable, ReentrancyGuard, UUPSUpgradeable {
    IGoodDollar public gToken;

    // Authorized backend address that can trigger distributions
    address public backendSigner;

    // Rank => reward amount in G$ (18 decimals)
    mapping(string => uint256) public rankRewards;

    uint256 public constant DAILY_CLAIM_AMOUNT = 5e18; // 5 G$

    // ── Generic one-time bounties (e.g. first-clear rewards). Appended storage,
    //    so this stays UUPS-upgrade-safe. `ref` makes each bounty idempotent
    //    on-chain: a given ref pays out at most once, ever. ──
    uint256 public constant MAX_REWARD = 10000e18; // hard cap on any single bounty
    mapping(bytes32 => bool) public rewardRefUsed;

    event RewardDistributed(address indexed player, string rank, uint256 amount);
    event DailyClaimDistributed(address indexed player, uint256 amount);
    event BountyDistributed(address indexed player, uint256 amount, bytes32 indexed ref);
    event BackendSignerUpdated(address indexed signer);
    event FundsDeposited(address indexed from, uint256 amount);

    error OnlyBackend();
    error InsufficientPoolBalance();
    error ZeroAddress();
    error BadAmount();
    error RefAlreadyUsed();
    error RewardExpired();
    error InvalidRewardSignature();
    error PaymentRefUsed();

    modifier onlyBackend() {
        if (msg.sender != backendSigner) revert OnlyBackend();
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(address _gToken, address _backendSigner, address _owner) public initializer {
        __Ownable_init(_owner);
        if (_gToken == address(0) || _backendSigner == address(0)) revert ZeroAddress();
        gToken = IGoodDollar(_gToken);
        backendSigner = _backendSigner;

        // Set rank rewards
        rankRewards["Bronze"]   = 10e18;
        rankRewards["Silver"]   = 20e18;
        rankRewards["Gold"]     = 40e18;
        rankRewards["Platinum"] = 80e18;
        rankRewards["Diamond"]  = 150e18;
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}

    function distributeRankUpReward(address player, string calldata newRank)
        external
        onlyBackend
        nonReentrant
    {
        uint256 amount = rankRewards[newRank];
        require(amount > 0, "Unknown rank");
        if (gToken.balanceOf(address(this)) < amount) revert InsufficientPoolBalance();

        gToken.transfer(player, amount);
        emit RewardDistributed(player, newRank, amount);
    }

    /// @notice Pay an arbitrary one-time bounty (first-clear, competition, etc.).
    /// @dev `ref` is a caller-chosen idempotency key — the same ref can only ever
    ///      pay once, so a retrying/duplicating backend can never double-spend.
    function distributeReward(address player, uint256 amount, bytes32 ref)
        external
        onlyBackend
        nonReentrant
    {
        if (player == address(0)) revert ZeroAddress();
        if (amount == 0 || amount > MAX_REWARD) revert BadAmount();
        if (rewardRefUsed[ref]) revert RefAlreadyUsed();
        if (gToken.balanceOf(address(this)) < amount) revert InsufficientPoolBalance();

        rewardRefUsed[ref] = true; // set BEFORE transfer (checks-effects-interactions)
        gToken.transfer(player, amount);
        emit BountyDistributed(player, amount, ref);
    }

    // ── Signed rewards ───────────────────────────────────────────────────────
    // The backend signs a reward (EIP-712) and ANY wallet may submit it; the G$
    // always goes to `player`. The player's own wallet normally sends it, so the
    // player is the transaction sender; if they never do, the relay sends the
    // same calldata. Shares `rewardRefUsed` with distributeReward, so a ref pays
    // at most once whichever path lands it. No new storage: the EIP-712 domain
    // is computed on the fly.

    bytes32 private constant _DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 public constant REWARD_TYPEHASH =
        keccak256("Reward(address player,uint256 amount,bytes32 ref,uint256 deadline)");

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(
            _DOMAIN_TYPEHASH,
            keccak256(bytes("ValorRewardPool")),
            keccak256(bytes("1")),
            block.chainid,
            address(this)
        ));
    }

    function claimReward(address player, uint256 amount, bytes32 ref, uint256 deadline, bytes calldata sig)
        external
        nonReentrant
    {
        if (block.timestamp > deadline) revert RewardExpired();
        bytes32 digest = keccak256(abi.encodePacked(
            "\x19\x01", domainSeparator(),
            keccak256(abi.encode(REWARD_TYPEHASH, player, amount, ref, deadline))
        ));
        (address signer, ECDSA.RecoverError err, ) = ECDSA.tryRecover(digest, sig);
        if (err != ECDSA.RecoverError.NoError || signer != backendSigner) revert InvalidRewardSignature();
        if (player == address(0)) revert ZeroAddress();
        if (amount == 0 || amount > MAX_REWARD) revert BadAmount();
        if (rewardRefUsed[ref]) revert RefAlreadyUsed();
        if (gToken.balanceOf(address(this)) < amount) revert InsufficientPoolBalance();

        rewardRefUsed[ref] = true; // set BEFORE transfer (checks-effects-interactions)
        gToken.transfer(player, amount);
        emit BountyDistributed(player, amount, ref);
    }

    // ── Player payments ──────────────────────────────────────────────────────
    // A player moves their OWN G$ through the pool, so the transaction is theirs and
    // lands on a Valor contract: a duel stake or re-arm into the pool, a debt
    // repayment, a withdrawal to their own address with the fee to the treasury.
    // The pool is the permit spender; it only ever moves G$ from the caller
    // (`pay`, `payWithPermit`), or, for the backend fallback when the player's own
    // send fails, from a payer who signed a permit or allowance for it (`payFor`).
    // `ref` is one-time, so the same payment can never be taken twice whichever
    // path lands it. Storage appended after `rewardRefUsed`.

    /// payment ref => taken
    mapping(bytes32 => bool) public paymentRefUsed;

    event PlayerPayment(
        address indexed payer, address indexed to, uint256 amount, address feeTo, uint256 fee, bytes32 indexed ref
    );

    /// Pay from the caller's existing allowance to this pool (e.g. a re-arm session cap).
    function pay(address to, uint256 amount, address feeTo, uint256 fee, bytes32 ref) external nonReentrant {
        _pay(msg.sender, to, amount, feeTo, fee, ref);
    }

    /// Pay with an EIP-2612 permit for `permitValue` (>= amount + fee) signed by the caller.
    function payWithPermit(
        address to, uint256 amount, address feeTo, uint256 fee, bytes32 ref,
        uint256 permitValue, uint256 deadline, uint8 v, bytes32 r, bytes32 s
    ) external nonReentrant {
        _permit(msg.sender, permitValue, deadline, v, r, s);
        _pay(msg.sender, to, amount, feeTo, fee, ref);
    }

    /// Backend fallback: the same payment for a payer whose own send failed, using the
    /// permit they signed (deadline 0 = use their existing allowance to this pool).
    function payFor(
        address payer, address to, uint256 amount, address feeTo, uint256 fee, bytes32 ref,
        uint256 permitValue, uint256 deadline, uint8 v, bytes32 r, bytes32 s
    ) external onlyBackend nonReentrant {
        if (deadline != 0) _permit(payer, permitValue, deadline, v, r, s);
        _pay(payer, to, amount, feeTo, fee, ref);
    }

    /// A permit that was already used (e.g. submitted by someone else first) must not
    /// block the payment: the allowance it granted is what transferFrom checks.
    function _permit(address owner, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) private {
        try IERC20Permit(address(gToken)).permit(owner, address(this), value, deadline, v, r, s) {} catch {}
    }

    function _pay(address payer, address to, uint256 amount, address feeTo, uint256 fee, bytes32 ref) private {
        if (to == address(0) || (fee > 0 && feeTo == address(0))) revert ZeroAddress();
        if (amount == 0) revert BadAmount();
        if (paymentRefUsed[ref]) revert PaymentRefUsed();
        paymentRefUsed[ref] = true;
        require(IERC20(address(gToken)).transferFrom(payer, to, amount), "transfer failed");
        if (fee > 0) require(IERC20(address(gToken)).transferFrom(payer, feeTo, fee), "fee transfer failed");
        emit PlayerPayment(payer, to, amount, feeTo, fee, ref);
    }

    function distributeDailyClaim(address player) external onlyBackend nonReentrant {
        if (gToken.balanceOf(address(this)) < DAILY_CLAIM_AMOUNT) revert InsufficientPoolBalance();
        gToken.transfer(player, DAILY_CLAIM_AMOUNT);
        emit DailyClaimDistributed(player, DAILY_CLAIM_AMOUNT);
    }

    function setBackendSigner(address _signer) external onlyOwner {
        if (_signer == address(0)) revert ZeroAddress();
        backendSigner = _signer;
        emit BackendSignerUpdated(_signer);
    }

    function setRankReward(string calldata rank, uint256 amount) external onlyOwner {
        rankRewards[rank] = amount;
    }

    function poolBalance() external view returns (uint256) {
        return gToken.balanceOf(address(this));
    }
}
