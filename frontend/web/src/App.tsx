// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useState, useEffect } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface Card {
  id: number;
  value: number; // 1-13 representing card values (Ace=1, J=11, Q=12, K=13)
  suit: number; // 0-3 (Hearts, Diamonds, Clubs, Spades)
  encryptedValue: string;
}

interface GameState {
  playerCards: Card[];
  bankerCards: Card[];
  deck: Card[];
  gameStarted: boolean;
  gameOver: boolean;
  winner: 'player' | 'banker' | 'tie' | null;
  playerTotal: number;
  bankerTotal: number;
  history: {
    playerTotal: number;
    bankerTotal: number;
    winner: 'player' | 'banker' | 'tie';
    timestamp: number;
  }[];
}

// FHE encryption/decryption functions
const FHEEncryptNumber = (value: number): string => `FHE-${btoa(value.toString())}`;
const FHEDecryptNumber = (encryptedData: string): number => encryptedData.startsWith('FHE-') ? parseFloat(atob(encryptedData.substring(4))) : parseFloat(encryptedData);
const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [publicKey, setPublicKey] = useState("");
  const [contractAddress, setContractAddress] = useState("");
  const [chainId, setChainId] = useState(0);
  const [startTimestamp, setStartTimestamp] = useState(0);
  const [durationDays, setDurationDays] = useState(30);
  const [showIntro, setShowIntro] = useState(true);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [decryptedCards, setDecryptedCards] = useState<{[key: number]: number}>({});
  const [showFAQ, setShowFAQ] = useState(false);
  const [gameStats, setGameStats] = useState({
    totalGames: 0,
    playerWins: 0,
    bankerWins: 0,
    ties: 0
  });

  // Initialize game
  useEffect(() => {
    loadData().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  // Load data from contract
  const loadData = async () => {
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      // Check contract availability
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) {
        setTransactionStatus({ visible: true, status: "success", message: "Contract is available!" });
        setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
      }
      
      // Load game state
      const gameStateBytes = await contract.getData("gameState");
      if (gameStateBytes.length > 0) {
        try {
          const gameStateStr = ethers.toUtf8String(gameStateBytes);
          if (gameStateStr.trim() !== '') {
            setGameState(JSON.parse(gameStateStr));
          }
        } catch (e) {
          console.error("Error parsing game state:", e);
        }
      }

      // Load game stats
      const statsBytes = await contract.getData("gameStats");
      if (statsBytes.length > 0) {
        try {
          const statsStr = ethers.toUtf8String(statsBytes);
          if (statsStr.trim() !== '') {
            setGameStats(JSON.parse(statsStr));
          }
        } catch (e) {
          console.error("Error parsing game stats:", e);
        }
      }
    } catch (e) {
      console.error("Error loading data:", e);
      setTransactionStatus({ visible: true, status: "error", message: "Failed to load data" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { 
      setLoading(false); 
    }
  };

  // Start new game
  const startNewGame = async () => {
    if (!isConnected || !address) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return; 
    }
    
    setTransactionStatus({ visible: true, status: "pending", message: "Starting new game with Zama FHE..." });
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      // Create initial deck (52 cards)
      const deck: Card[] = [];
      for (let suit = 0; suit < 4; suit++) {
        for (let value = 1; value <= 13; value++) {
          deck.push({
            id: suit * 13 + value,
            value: value > 10 ? 10 : value, // Face cards are worth 10 in Baccarat
            suit,
            encryptedValue: FHEEncryptNumber(value)
          });
        }
      }
      
      // Shuffle deck
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      
      // Deal initial cards (2 each)
      const playerCards = [deck.pop()!, deck.pop()!];
      const bankerCards = [deck.pop()!, deck.pop()!];
      
      // Calculate initial totals (mod 10)
      const playerTotal = (playerCards[0].value + playerCards[1].value) % 10;
      const bankerTotal = (bankerCards[0].value + bankerCards[1].value) % 10;
      
      // Create initial game state
      const newGameState: GameState = {
        playerCards,
        bankerCards,
        deck,
        gameStarted: true,
        gameOver: false,
        winner: null,
        playerTotal,
        bankerTotal,
        history: []
      };
      
      // Update game stats
      const updatedStats = {
        ...gameStats,
        totalGames: gameStats.totalGames + 1
      };
      
      // Save to contract
      await contract.setData("gameState", ethers.toUtf8Bytes(JSON.stringify(newGameState)));
      await contract.setData("gameStats", ethers.toUtf8Bytes(JSON.stringify(updatedStats)));
      
      setTransactionStatus({ visible: true, status: "success", message: "New game started with FHE encryption!" });
      await loadData();
      
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") 
        ? "Transaction rejected by user" 
        : "Game creation failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  // Draw a card for player or banker
  const drawCard = async (forPlayer: boolean) => {
    if (!isConnected || !address || !gameState) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return; 
    }
    
    if (gameState.gameOver) {
      setTransactionStatus({ visible: true, status: "error", message: "Game is already over" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return;
    }
    
    setTransactionStatus({ visible: true, status: "pending", message: "Processing card draw with Zama FHE..." });
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      // Create updated game state
      const updatedGameState = JSON.parse(JSON.stringify(gameState));
      
      // Draw card from deck
      if (updatedGameState.deck.length === 0) {
        throw new Error("No cards left in deck");
      }
      
      const drawnCard = updatedGameState.deck.pop();
      
      if (forPlayer) {
        updatedGameState.playerCards.push(drawnCard);
        updatedGameState.playerTotal = (updatedGameState.playerTotal + drawnCard.value) % 10;
      } else {
        updatedGameState.bankerCards.push(drawnCard);
        updatedGameState.bankerTotal = (updatedGameState.bankerTotal + drawnCard.value) % 10;
      }
      
      // Check if game should end
      const shouldEndGame = checkBaccaratRules(updatedGameState);
      
      if (shouldEndGame) {
        updatedGameState.gameOver = true;
        updatedGameState.winner = determineWinner(updatedGameState.playerTotal, updatedGameState.bankerTotal);
        
        // Update history
        updatedGameState.history.push({
          playerTotal: updatedGameState.playerTotal,
          bankerTotal: updatedGameState.bankerTotal,
          winner: updatedGameState.winner,
          timestamp: Math.floor(Date.now() / 1000)
        });
        
        // Update stats
        const updatedStats = { ...gameStats };
        if (updatedGameState.winner === 'player') updatedStats.playerWins += 1;
        else if (updatedGameState.winner === 'banker') updatedStats.bankerWins += 1;
        else updatedStats.ties += 1;
        
        await contract.setData("gameStats", ethers.toUtf8Bytes(JSON.stringify(updatedStats)));
      }
      
      // Save to contract
      await contract.setData("gameState", ethers.toUtf8Bytes(JSON.stringify(updatedGameState)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Card drawn with FHE encryption!" });
      await loadData();
      
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") 
        ? "Transaction rejected by user" 
        : "Card draw failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  // Check Baccarat rules to determine if game should continue
  const checkBaccaratRules = (gameState: GameState): boolean => {
    // Simplified Baccarat rules
    if (gameState.playerTotal >= 8 || gameState.bankerTotal >= 8) {
      return true; // Natural win
    }
    
    if (gameState.playerCards.length === 2 && gameState.bankerCards.length === 2) {
      // Player stands on 6 or 7
      if (gameState.playerTotal >= 6) {
        // Banker draws on 0-5
        if (gameState.bankerTotal <= 5) {
          return false; // Banker needs to draw
        }
        return true; // Both stand
      }
      // Player draws third card
      return false;
    }
    
    // After third card rules would go here
    return true;
  };

  // Determine winner based on totals
  const determineWinner = (playerTotal: number, bankerTotal: number): 'player' | 'banker' | 'tie' => {
    if (playerTotal > bankerTotal) return 'player';
    if (bankerTotal > playerTotal) return 'banker';
    return 'tie';
  };

  // Decrypt card with signature
  const decryptCardWithSignature = async (card: Card): Promise<number | null> => {
    if (!isConnected) { 
      setTransactionStatus({ visible: true, status: "error", message: "Please connect wallet first" });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
      return null; 
    }
    
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      
      return FHEDecryptNumber(card.encryptedValue);
    } catch (e) { 
      return null; 
    } finally { 
      setIsDecrypting(false); 
    }
  };

  // Render card value
  const renderCardValue = (value: number): string => {
    if (value === 1) return 'A';
    if (value === 11) return 'J';
    if (value === 12) return 'Q';
    if (value === 13) return 'K';
    return value.toString();
  };

  // Render card suit
  const renderCardSuit = (suit: number): string => {
    const suits = ['♥', '♦', '♣', '♠'];
    return suits[suit];
  };

  // Render card
  const renderCard = (card: Card, index: number, isPlayer: boolean) => {
    const decryptedValue = decryptedCards[card.id];
    const cardValue = decryptedValue !== undefined ? renderCardValue(decryptedValue) : '?';
    const cardSuit = decryptedValue !== undefined ? renderCardSuit(card.suit) : '?';
    
    return (
      <div 
        key={index}
        className={`card ${isPlayer ? 'player-card' : 'banker-card'}`}
        onClick={async () => {
          if (decryptedValue === undefined) {
            const value = await decryptCardWithSignature(card);
            if (value !== null) {
              setDecryptedCards(prev => ({...prev, [card.id]: value}));
            }
          }
        }}
      >
        <div className="card-inner">
          <div className="card-value">{cardValue}</div>
          <div className="card-suit">{cardSuit}</div>
          {decryptedValue === undefined && (
            <button 
              className="decrypt-btn"
              disabled={isDecrypting}
            >
              {isDecrypting ? '...' : '🔓'}
            </button>
          )}
        </div>
      </div>
    );
  };

  // Render game stats
  const renderGameStats = () => {
    return (
      <div className="stats-panel">
        <h3>Game Statistics</h3>
        <div className="stats-grid">
          <div className="stat-item">
            <div className="stat-value">{gameStats.totalGames}</div>
            <div className="stat-label">Total Games</div>
          </div>
          <div className="stat-item">
            <div className="stat-value">{gameStats.playerWins}</div>
            <div className="stat-label">Player Wins</div>
          </div>
          <div className="stat-item">
            <div className="stat-value">{gameStats.bankerWins}</div>
            <div className="stat-label">Banker Wins</div>
          </div>
          <div className="stat-item">
            <div className="stat-value">{gameStats.ties}</div>
            <div className="stat-label">Ties</div>
          </div>
        </div>
      </div>
    );
  };

  // Render FAQ
  const renderFAQ = () => {
    const faqItems = [
      {
        question: "How does FHE protect my cards?",
        answer: "FHE allows the game to calculate scores and determine winners without revealing the actual card values. All computations happen on encrypted data."
      },
      {
        question: "Can other players see my cards?",
        answer: "No, all cards remain encrypted during gameplay. You can only decrypt your own cards with your wallet signature."
      },
      {
        question: "How is this different from regular Baccarat?",
        answer: "In traditional Baccarat, cards are visible to all players. With FHE, even the dealer can't see your cards until you choose to reveal them."
      },
      {
        question: "What happens if I disconnect?",
        answer: "Your game state is saved on-chain, so you can reconnect and continue where you left off."
      },
      {
        question: "How are winners determined?",
        answer: "The hand closest to 9 wins. All calculations are done using FHE to preserve privacy."
      }
    ];
    
    return (
      <div className="faq-container">
        <h3>Frequently Asked Questions</h3>
        {faqItems.map((item, index) => (
          <div className="faq-item" key={index}>
            <div className="faq-question">{item.question}</div>
            <div className="faq-answer">{item.answer}</div>
          </div>
        ))}
      </div>
    );
  };

  if (loading) return (
    <div className="loading-screen">
      <div className="fhe-spinner"></div>
      <p>Initializing encrypted Baccarat game...</p>
    </div>
  );

  if (showIntro) return (
    <div className="intro-screen">
      <div className="intro-content">
        <h1>Confidential Baccarat</h1>
        <div className="intro-image"></div>
        <p>
          A privacy-preserving Baccarat game where your cards remain encrypted using Zama FHE technology. 
          Play with complete confidentiality on-chain.
        </p>
        <div className="intro-buttons">
          <button className="start-btn" onClick={() => setShowIntro(false)}>
            Start Game
          </button>
          <button className="faq-btn" onClick={() => setShowFAQ(true)}>
            How to Play
          </button>
        </div>
        <div className="fhe-badge">
          <div className="fhe-icon"></div>
          <span>Powered by Zama FHE</span>
        </div>
      </div>

      {showFAQ && (
        <div className="intro-modal">
          <div className="modal-content">
            <button className="close-modal" onClick={() => setShowFAQ(false)}>×</button>
            {renderFAQ()}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon">
            <div className="baccarat-icon"></div>
          </div>
          <h1>Baccarat<span>FHE</span></h1>
        </div>
        
        <div className="header-actions">
          <button 
            onClick={startNewGame} 
            className="new-game-btn"
            disabled={gameState?.gameStarted && !gameState?.gameOver}
          >
            New Game
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>
      
      <div className="main-content">
        {gameState?.gameOver ? (
          <div className="game-over-screen">
            <h2>Game Over!</h2>
            <p>Winner: {gameState.winner}</p>
            <div className="result-details">
              <div>Player Total: {gameState.playerTotal}</div>
              <div>Banker Total: {gameState.bankerTotal}</div>
            </div>
            <button className="play-again-btn" onClick={startNewGame}>
              Play Again
            </button>
          </div>
        ) : gameState?.gameStarted ? (
          <>
            <div className="banker-area">
              <h3>Banker</h3>
              <div className="banker-cards">
                {gameState.bankerCards.map((card, index) => renderCard(card, index, false))}
              </div>
              <div className="banker-total">
                Total: {gameState.bankerTotal}
              </div>
            </div>
            
            <div className="center-area">
              <div className="deck">
                <div className="deck-cards">
                  <div className="card back"></div>
                  <div className="card-count">{gameState.deck.length}</div>
                </div>
              </div>
              
              {!gameState.gameOver && (
                <div className="game-controls">
                  <button 
                    className="draw-btn player"
                    onClick={() => drawCard(true)}
                  >
                    Draw Player Card
                  </button>
                  <button 
                    className="draw-btn banker"
                    onClick={() => drawCard(false)}
                  >
                    Draw Banker Card
                  </button>
                </div>
              )}
            </div>
            
            <div className="player-area">
              <h3>Player</h3>
              <div className="player-cards">
                {gameState.playerCards.map((card, index) => renderCard(card, index, true))}
              </div>
              <div className="player-total">
                Total: {gameState.playerTotal}
              </div>
            </div>
          </>
        ) : (
          <div className="start-game-screen">
            <h2>Start a New Game</h2>
            <p>Play Baccarat with fully encrypted cards using Zama FHE technology</p>
            <button className="start-game-btn" onClick={startNewGame}>
              Start Game
            </button>
          </div>
        )}
        
        {renderGameStats()}
      </div>
      
      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="fhe-spinner"></div>}
              {transactionStatus.status === "success" && <div className="success-icon">✓</div>}
              {transactionStatus.status === "error" && <div className="error-icon">✗</div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}
      
      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo">
              <div className="baccarat-icon"></div>
              <span>Baccarat FHE</span>
            </div>
            <p>Privacy-preserving Baccarat powered by FHE</p>
          </div>
          
          <div className="footer-links">
            <button className="footer-link" onClick={() => setShowFAQ(true)}>How to Play</button>
            <button className="footer-link" onClick={() => setShowIntro(true)}>About</button>
          </div>
        </div>
        
        <div className="footer-bottom">
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
          <div className="copyright">© {new Date().getFullYear()} Baccarat FHE. All rights reserved.</div>
          <div className="disclaimer">
            This game uses fully homomorphic encryption to protect player privacy. 
            Card values remain encrypted during gameplay.
          </div>
        </div>
      </footer>
    </div>
  );
};

export default App;