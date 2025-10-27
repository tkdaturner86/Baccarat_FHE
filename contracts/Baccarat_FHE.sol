pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";


contract BaccaratFHE is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchClosed();
    error InvalidBatchState();
    error InvalidCardValue();
    error InvalidNumberOfCards();
    error ReplayAttempt();
    error StateMismatch();
    error InvalidProof();

    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event CooldownSet(uint256 cooldownSeconds);
    event Paused(address account);
    event Unpaused(address account);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event HandsSubmitted(uint256 indexed batchId, address indexed provider, uint256 encryptedPlayerCard1, uint256 encryptedPlayerCard2, uint256 encryptedBankerCard1, uint256 encryptedBankerCard2);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 indexed batchId, uint8 playerScore, uint8 bankerScore, uint8 winner);

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }

    struct EncryptedHand {
        euint32 playerCard1;
        euint32 playerCard2;
        euint32 bankerCard1;
        euint32 bankerCard2;
    }

    struct EncryptedRoundState {
        euint32 playerScore;
        euint32 bankerScore;
        ebool playerNatural;
        ebool bankerNatural;
        ebool playerStands;
        ebool bankerStands;
    }

    address public owner;
    mapping(address => bool) public isProvider;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    uint256 public currentBatchId;
    mapping(uint256 => bool) public isBatchOpen;
    mapping(uint256 => EncryptedHand) public encryptedHands;
    mapping(uint256 => EncryptedRoundState) public encryptedRoundStates;

    mapping(uint256 => DecryptionContext) public decryptionContexts;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier submissionCooldown() {
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    modifier decryptionRequestCooldown() {
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    constructor() {
        owner = msg.sender;
        cooldownSeconds = 30; 
    }

    function addProvider(address _provider) external onlyOwner {
        isProvider[_provider] = true;
        emit ProviderAdded(_provider);
    }

    function removeProvider(address _provider) external onlyOwner {
        isProvider[_provider] = false;
        emit ProviderRemoved(_provider);
    }

    function setCooldown(uint256 _cooldownSeconds) external onlyOwner {
        cooldownSeconds = _cooldownSeconds;
        emit CooldownSet(_cooldownSeconds);
    }

    function pause() external onlyOwner whenNotPaused {
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyOwner {
        require(paused, "Contract not paused");
        paused = false;
        emit Unpaused(msg.sender);
    }

    function openBatch() external onlyOwner whenNotPaused {
        currentBatchId++;
        isBatchOpen[currentBatchId] = true;
        emit BatchOpened(currentBatchId);
    }

    function closeBatch(uint256 _batchId) external onlyOwner whenNotPaused {
        if (!isBatchOpen[_batchId]) revert InvalidBatchState();
        isBatchOpen[_batchId] = false;
        emit BatchClosed(_batchId);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32[4] memory cards) internal {
        for (uint i = 0; i < cards.length; i++) {
            if (!cards[i].isInitialized()) {
                cards[i] = FHE.asEuint32(0);
            }
        }
    }

    function _requireInitialized(euint32[4] memory cards) internal pure {
        for (uint i = 0; i < cards.length; i++) {
            if (!cards[i].isInitialized()) {
                revert("FHE: euint32 not initialized");
            }
        }
    }

    function _mod10(euint32 _value) internal view returns (euint32) {
        euint32 ten = FHE.asEuint32(10);
        euint32 m = _value;
        euint32 r = FHE.asEuint32(0);
        euint32 zero = FHE.asEuint32(0);
        ebool done = FHE.asEBool(false);

        for (uint i = 0; i < 5; i++) { 
            euint32 sub = m.sub(ten);
            ebool is_ge_ten = m.ge(ten);
            r = r.add(is_ge_ten ? sub : zero);
            m = is_ge_ten ? sub : m;
            done = done.or(is_ge_ten);
        }
        return done ? r : m;
    }

    function _getCardValue(euint32 _card) internal view returns (euint32) {
        euint32 ten = FHE.asEuint32(10);
        euint32 cardMod10 = _mod10(_card);
        ebool is_face_card = cardMod10.le(FHE.asEuint32(0)); 
        return is_face_card ? zero : cardMod10;
    }

    function _calculateScore(euint32 card1, euint32 card2) internal view returns (euint32 score, ebool isNatural) {
        euint32 val1 = _getCardValue(card1);
        euint32 val2 = _getCardValue(card2);
        score = val1.add(val2);
        euint32 nine = FHE.asEuint32(9);
        euint32 eight = FHE.asEuint32(8);
        euint32 nine_or_eight = nine.add(eight); 

        ebool is_natural = score.le(nine_or_eight); 
        isNatural = is_natural;
        score = score.mod(nine.add(FHE.asEuint32(1))); 
    }

    function _determineWinner(euint32 playerScore, euint32 bankerScore) internal view returns (euint32) {
        ebool playerWins = playerScore.gt(bankerScore);
        ebool bankerWins = bankerScore.gt(playerScore);
        ebool tie = playerScore.eq(bankerScore);

        euint32 playerWinsVal = FHE.asEuint32(0); 
        euint32 bankerWinsVal = FHE.asEuint32(1);
        euint32 tieVal = FHE.asEuint32(2);

        return playerWins ? playerWinsVal : (bankerWins ? bankerWinsVal : tieVal);
    }

    function submitHands(
        uint256 _batchId,
        euint32 _playerCard1,
        euint32 _playerCard2,
        euint32 _bankerCard1,
        euint32 _bankerCard2
    ) external onlyProvider whenNotPaused submissionCooldown {
        if (!isBatchOpen[_batchId]) revert BatchClosed();
        if (!_playerCard1.isInitialized() || !_playerCard2.isInitialized() || !_bankerCard1.isInitialized() || !_bankerCard2.isInitialized()) {
            revert("FHE: euint32 not initialized");
        }

        encryptedHands[_batchId] = EncryptedHand(_playerCard1, _playerCard2, _bankerCard1, _bankerCard2);
        lastSubmissionTime[msg.sender] = block.timestamp;

        euint32 p1 = _playerCard1;
        euint32 p2 = _playerCard2;
        euint32 b1 = _bankerCard1;
        euint32 b2 = _bankerCard2;

        (euint32 playerScore, ebool playerNatural) = _calculateScore(p1, p2);
        (euint32 bankerScore, ebool bankerNatural) = _calculateScore(b1, b2);

        ebool playerStands = FHE.asEBool(false);
        ebool bankerStands = FHE.asEBool(false);

        euint32 five = FHE.asEuint32(5);
        euint32 six = FHE.asEuint32(6);
        euint32 seven = FHE.asEuint32(7);

        ebool playerScoreLessThanOrEq5 = playerScore.le(five);
        ebool playerScore6Or7 = playerScore.ge(six).and(playerScore.le(seven));
        ebool playerNaturalOrStands = playerNatural.or(playerScore6Or7);

        ebool bankerScoreLessThanOrEq5 = bankerScore.le(five);
        ebool bankerScore6Or7 = bankerScore.ge(six).and(bankerScore.le(seven));
        ebool bankerNaturalOrStands = bankerNatural.or(bankerScore6Or7);

        playerStands = playerNaturalOrStands;
        bankerStands = bankerNaturalOrStands;

        encryptedRoundStates[_batchId] = EncryptedRoundState(
            playerScore,
            bankerScore,
            playerNatural,
            bankerNatural,
            playerStands,
            bankerStands
        );

        emit HandsSubmitted(_batchId, msg.sender, _playerCard1.toBytes32(), _playerCard2.toBytes32(), _bankerCard1.toBytes32(), _bankerCard2.toBytes32());
    }

    function requestGameResultDecryption(uint256 _batchId) external onlyProvider whenNotPaused decryptionRequestCooldown {
        if (encryptedHands[_batchId].playerCard1.isZero() && encryptedHands[_batchId].playerCard2.isZero() &&
            encryptedHands[_batchId].bankerCard1.isZero() && encryptedHands[_batchId].bankerCard2.isZero()) {
            revert("No hands submitted for this batch");
        }

        euint32 playerScore = encryptedRoundStates[_batchId].playerScore;
        euint32 bankerScore = encryptedRoundStates[_batchId].bankerScore;

        euint32 winner = _determineWinner(playerScore, bankerScore);

        bytes32[] memory cts = new bytes32[](3);
        cts[0] = playerScore.toBytes32();
        cts[1] = bankerScore.toBytes32();
        cts[2] = winner.toBytes32();

        bytes32 stateHash = _hashCiphertexts(cts);
        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);
        decryptionContexts[requestId] = DecryptionContext({ batchId: _batchId, stateHash: stateHash, processed: false });
        lastDecryptionRequestTime[msg.sender] = block.timestamp;

        emit DecryptionRequested(requestId, _batchId);
    }

    function myCallback(
        uint256 requestId,
        bytes memory cleartexts,
        bytes memory proof
    ) public {
        if (decryptionContexts[requestId].processed) {
            revert ReplayAttempt();
        }

        uint256 batchId = decryptionContexts[requestId].batchId;

        euint32 playerScoreEnc = encryptedRoundStates[batchId].playerScore;
        euint32 bankerScoreEnc = encryptedRoundStates[batchId].bankerScore;
        euint32 winnerEnc = _determineWinner(playerScoreEnc, bankerScoreEnc);

        bytes32[] memory currentCts = new bytes32[](3);
        currentCts[0] = playerScoreEnc.toBytes32();
        currentCts[1] = bankerScoreEnc.toBytes32();
        currentCts[2] = winnerEnc.toBytes32();

        bytes32 currentStateHash = _hashCiphertexts(currentCts);

        if (currentStateHash != decryptionContexts[requestId].stateHash) {
            revert StateMismatch();
        }

        if (!FHE.checkSignatures(requestId, cleartexts, proof)) {
            revert InvalidProof();
        }

        uint8 playerScore = uint8(FHE.asUint32(abi.decode(cleartexts, (bytes32))));
        uint8 bankerScore = uint8(FHE.asUint32(abi.decode(cleartexts[32:], (bytes32))));
        uint8 winner = uint8(FHE.asUint32(abi.decode(cleartexts[64:], (bytes32))));

        decryptionContexts[requestId].processed = true;
        emit DecryptionCompleted(requestId, batchId, playerScore, bankerScore, winner);
    }
}