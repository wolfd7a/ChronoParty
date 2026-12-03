import { GameProvider, useGame } from './context/GameContext';
import Home from './screens/Home';
import Game from './screens/Game';
import Results from './screens/Results';
import Setup from './screens/Setup';
import './App.css';

import RoundResults from './screens/RoundResults';
import NoctambuleGame from './games/noctambule/NoctambuleGame';

const GameContainer = () => {
  const { gameState, setGameState } = useGame();

  // Noctambule takes over the whole viewport, so it renders outside the container.
  if (gameState === 'noctambule') {
    return <NoctambuleGame onExit={() => setGameState('home')} />;
  }

  return (
    <div className="app-container">
      {gameState === 'setup' && <Setup />}
      {gameState === 'home' && <Home />}
      {gameState === 'playing' && <Game />}
      {gameState === 'round_results' && <RoundResults />}
      {(gameState === 'results' || gameState === 'final_results') && <Results />}
    </div>
  );
};

function App() {
  return (
    <GameProvider>
      <GameContainer />
    </GameProvider>
  );
}

export default App;
