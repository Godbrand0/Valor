// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title ValorGameRecord — Immutable on-chain log of game events (UUPS upgradeable)
/// @notice Backend emits events here after each significant game action.
///         Events are permanent and publicly verifiable on Celo.
contract ValorGameRecord is OwnableUpgradeable, UUPSUpgradeable {
    // The backend signer is the only address authorized to record events
    address public backendSigner;

    event CharacterClaimed(
        address indexed player,
        string characterClass,
        string characterName,
        uint256 timestamp
    );

    event BattleRecorded(
        bytes32 indexed battleId,
        address indexed winner,
        address indexed loser,
        uint8 xpWinner,
        uint8 xpLoser,
        bool isBot,
        uint256 timestamp
    );

    event RankUp(
        address indexed player,
        string newRank,
        uint256 timestamp
    );

    /// @notice A wallet passed GoodDollar identity verification through Valor's
    ///         own onboarding flow. Deliberately a distinct event from
    ///         BattleRecorded/CharacterClaimed: a wallet can verify and never
    ///         claim a character, and off-chain analytics that already treat
    ///         BattleRecorded as "played" must not silently start counting
    ///         verification-only wallets as players.
    event VerificationRecorded(address indexed wallet, uint256 timestamp);

    /// @notice A player began a scored attempt (e.g. a Gauntlet run) that may
    ///         never be submitted. Distinct from BattleRecorded, which requires
    ///         a winner/loser — an attempt has no result yet, so recording it
    ///         here (rather than faking a BattleRecorded outcome) keeps
    ///         "started" and "completed" from being conflated on-chain.
    ///         `mode` is a free-form string so future attempt-shaped flows can
    ///         reuse this event without another contract change.
    event AttemptStarted(
        bytes32 indexed attemptId,
        address indexed player,
        string mode,
        uint256 timestamp
    );

    error OnlyBackend();
    error ZeroAddress();
    error RecordExpired();
    error InvalidRecordSignature();
    error AlreadyRecorded();

    modifier onlyBackend() {
        if (msg.sender != backendSigner) revert OnlyBackend();
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(address _backendSigner, address _owner) public initializer {
        __Ownable_init(_owner);
        if (_backendSigner == address(0)) revert ZeroAddress();
        backendSigner = _backendSigner;
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}

    /// @notice Record that a player claimed (created) their character
    function claimCharacter(
        address player,
        string calldata characterClass,
        string calldata characterName
    ) external onlyBackend {
        emit CharacterClaimed(player, characterClass, characterName, block.timestamp);
    }

    /// @notice Record the outcome of a battle
    /// @param battleId  UUID of the battle (16 bytes, zero-padded to 32)
    /// @param winner    Winning wallet (address(0) = bot)
    /// @param loser     Losing wallet (address(0) = bot)
    /// @param xpWinner  XP awarded to winner
    /// @param xpLoser   XP awarded to loser
    /// @param isBot     True if this was a bot fight
    function recordBattle(
        bytes32 battleId,
        address winner,
        address loser,
        uint8 xpWinner,
        uint8 xpLoser,
        bool isBot
    ) external onlyBackend {
        emit BattleRecorded(battleId, winner, loser, xpWinner, xpLoser, isBot, block.timestamp);
    }

    /// @notice Record that a player ranked up
    function recordRankUp(address player, string calldata newRank) external onlyBackend {
        emit RankUp(player, newRank, block.timestamp);
    }

    /// @notice Record that a wallet passed GoodDollar verification through Valor.
    ///         Called once per wallet — the backend is responsible for only
    ///         calling this the first time a wallet is confirmed verified, so
    ///         a re-check on every app visit does not spam the chain.
    function recordVerification(address wallet) external onlyBackend {
        emit VerificationRecorded(wallet, block.timestamp);
    }

    /// @notice Record that a player started a scored attempt (no result yet).
    /// @param attemptId  Unique id for the attempt (e.g. a run UUID, zero-padded to 32)
    /// @param player     The wallet that started the attempt
    /// @param mode       Which flow this is ("gauntlet", etc.)
    function recordAttempt(bytes32 attemptId, address player, string calldata mode) external onlyBackend {
        emit AttemptStarted(attemptId, player, mode, block.timestamp);
    }

    function setBackendSigner(address _signer) external onlyOwner {
        if (_signer == address(0)) revert ZeroAddress();
        backendSigner = _signer;
    }

    // ── Signed records ───────────────────────────────────────────────────────
    // The backend signs a record (EIP-712) and ANY wallet may submit it. The
    // player's own wallet normally sends it, so the player is the transaction
    // sender (which is what activity trackers count); if they never do, the
    // relay sends the very same calldata. Each record lands at most once.
    //
    // Storage is appended after `backendSigner`, and the EIP-712 domain is
    // computed on the fly, so this upgrade leaves the existing layout intact.

    /// keccak256(abi.encode(typehash, id)) => recorded
    mapping(bytes32 => bool) public recordUsed;

    bytes32 private constant _DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 public constant CHARACTER_TYPEHASH =
        keccak256("CharacterClaim(bytes32 id,address player,string characterClass,string characterName,uint256 deadline)");
    bytes32 public constant BATTLE_TYPEHASH =
        keccak256("Battle(bytes32 battleId,address winner,address loser,uint8 xpWinner,uint8 xpLoser,bool isBot,uint256 deadline)");
    bytes32 public constant RANKUP_TYPEHASH =
        keccak256("RankUp(bytes32 id,address player,string newRank,uint256 deadline)");
    bytes32 public constant VERIFICATION_TYPEHASH =
        keccak256("Verification(bytes32 id,address wallet,uint256 deadline)");
    bytes32 public constant ATTEMPT_TYPEHASH =
        keccak256("Attempt(bytes32 attemptId,address player,string mode,uint256 deadline)");

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(
            _DOMAIN_TYPEHASH,
            keccak256(bytes("ValorGameRecord")),
            keccak256(bytes("1")),
            block.chainid,
            address(this)
        ));
    }

    /// @notice Has the record `id` of this kind (`typehash`) already landed?
    function isRecorded(bytes32 typehash, bytes32 id) external view returns (bool) {
        return recordUsed[keccak256(abi.encode(typehash, id))];
    }

    function _useRecord(bytes32 typehash, bytes32 id, bytes32 structHash, uint256 deadline, bytes calldata sig) private {
        if (block.timestamp > deadline) revert RecordExpired();
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
        (address signer, ECDSA.RecoverError err, ) = ECDSA.tryRecover(digest, sig);
        if (err != ECDSA.RecoverError.NoError || signer != backendSigner) revert InvalidRecordSignature();
        bytes32 key = keccak256(abi.encode(typehash, id));
        if (recordUsed[key]) revert AlreadyRecorded();
        recordUsed[key] = true;
    }

    function claimCharacterSigned(
        bytes32 id,
        address player,
        string calldata characterClass,
        string calldata characterName,
        uint256 deadline,
        bytes calldata sig
    ) external {
        _useRecord(CHARACTER_TYPEHASH, id, keccak256(abi.encode(
            CHARACTER_TYPEHASH, id, player, keccak256(bytes(characterClass)), keccak256(bytes(characterName)), deadline
        )), deadline, sig);
        emit CharacterClaimed(player, characterClass, characterName, block.timestamp);
    }

    function recordBattleSigned(
        bytes32 battleId,
        address winner,
        address loser,
        uint8 xpWinner,
        uint8 xpLoser,
        bool isBot,
        uint256 deadline,
        bytes calldata sig
    ) external {
        _useRecord(BATTLE_TYPEHASH, battleId, keccak256(abi.encode(
            BATTLE_TYPEHASH, battleId, winner, loser, xpWinner, xpLoser, isBot, deadline
        )), deadline, sig);
        emit BattleRecorded(battleId, winner, loser, xpWinner, xpLoser, isBot, block.timestamp);
    }

    function recordRankUpSigned(bytes32 id, address player, string calldata newRank, uint256 deadline, bytes calldata sig)
        external
    {
        _useRecord(RANKUP_TYPEHASH, id, keccak256(abi.encode(
            RANKUP_TYPEHASH, id, player, keccak256(bytes(newRank)), deadline
        )), deadline, sig);
        emit RankUp(player, newRank, block.timestamp);
    }

    function recordVerificationSigned(bytes32 id, address wallet, uint256 deadline, bytes calldata sig) external {
        _useRecord(VERIFICATION_TYPEHASH, id, keccak256(abi.encode(VERIFICATION_TYPEHASH, id, wallet, deadline)), deadline, sig);
        emit VerificationRecorded(wallet, block.timestamp);
    }

    function recordAttemptSigned(bytes32 attemptId, address player, string calldata mode, uint256 deadline, bytes calldata sig)
        external
    {
        _useRecord(ATTEMPT_TYPEHASH, attemptId, keccak256(abi.encode(
            ATTEMPT_TYPEHASH, attemptId, player, keccak256(bytes(mode)), deadline
        )), deadline, sig);
        emit AttemptStarted(attemptId, player, mode, block.timestamp);
    }
}
