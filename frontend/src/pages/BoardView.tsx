import { hostFetch } from '../lib/hostAuth';
import { emitHostSession } from '../lib/hostSessionAuth';
import { THEME_MEDIA_ID } from '@shared/mediaControls';
import { getCompetitors } from '@shared/competitors';
import ResponseMedia from '../components/shared/ResponseMedia';
import QuestionClueMedia from '../components/shared/QuestionClueMedia';
import BoardBuzzerDock from '../components/shared/BoardBuzzerDock';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { socket } from '../socket';
import { useGameStore } from '../store/gameStore';
import type { Board, GameState } from '@shared/types';
import { SOCKET_EVENTS } from '@shared/socketEvents';
import { playDailyDouble, playBuzzerReady, playBuzzIn, playWrong, preloadGameIntro, playGameIntro } from '../utils/sounds';
import FinalBoardScreen from '../components/final/FinalBoardScreen';
import LobbyBoardScreen from '../components/shared/LobbyBoardScreen';
import Leaderboard from '../components/shared/Leaderboard';
import SoundControl from '../components/shared/SoundControl';
import { BoardMediaPlayers, silentMediaSource } from '../components/shared/BoardMediaPlayers';
import { getRound, isRoundComplete } from '../utils/rounds';
import { formatScore } from '../utils/format';
import { useBoardImagePreload } from '../hooks/useBoardImagePreload';

const API = '/api';

export default function BoardView() {
  const boardView = useRef<HTMLDivElement>(null);
  const [roomClosed, setRoomClosed] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);

  const mediaParking = useRef<HTMLDivElement>(null);
  const [mediaPlayers] = useState(() => {
    const video = document.createElement('video');
    video.playsInline = true;
    video.controls = true;
    video.setAttribute('aria-label', 'Correct answer video');
    return { video, audio: document.createElement('audio'), recording: document.createElement('audio') };
  });
  const primeMediaPlayers = useCallback(() => {
    const parking = mediaParking.current;
    if (!parking) return;
    for (const player of Object.values(mediaPlayers)) {
      if (player.hasAttribute('src')) continue;
      if (!player.parentElement) parking.appendChild(player);
      player.src = silentMediaSource;
      void Promise.resolve(player.play()).catch(() => {
        if (player.getAttribute('src') === silentMediaSource) player.removeAttribute('src');
      });
    }
  }, [mediaPlayers]);

  useEffect(() => {
    function syncFullscreen() {
      setIsFullscreen(document.fullscreenElement === boardView.current);
      setFullscreenError(false);
    }

    async function exitFullscreenOnQ(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key.toLowerCase() !== 'q' || document.fullscreenElement !== boardView.current) return;

      event.preventDefault();
      setFullscreenError(false);
      try {
        await document.exitFullscreen();
      } catch {
        setFullscreenError(true);
      }
    }

    document.addEventListener('fullscreenchange', syncFullscreen);
    window.addEventListener('keydown', exitFullscreenOnQ);
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      window.removeEventListener('keydown', exitFullscreenOnQ);
    };
  }, []);

  async function enterFullscreen() {
    const view = boardView.current;
    if (!view) return;

    setFullscreenError(false);
    try {
      await view.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  }

  const fullscreenButton = document.fullscreenEnabled && !isFullscreen ? (
    <button
      type="button"
      aria-label="Fullscreen"
      title="Fullscreen"
      onClick={enterFullscreen}
      className="grid size-8 place-items-center rounded-md bg-gray-900 text-jeopardy-gold ring-1 ring-inset ring-white/10 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-jeopardy-gold"
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className="size-4">
        <path d="M6 2H2v4m8-4h4v4M2 10v4h4m8-4v4h-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  ) : null;

  return (
    <div ref={boardView} className="bg-jeopardy-dark [&:fullscreen]:overflow-auto">
      <div className="pointer-events-none fixed inset-x-0 top-0 z-[60]">
        {!roomClosed && <SoundControl onInteraction={primeMediaPlayers} />}
        {fullscreenError && (
          <p role="status" className="ml-auto mr-2 mt-2 w-fit rounded-md bg-jeopardy-dark px-3 py-2 text-sm text-white">
            Could not change fullscreen mode.
          </p>
        )}
      </div>
      <div hidden ref={mediaParking} />
      <BoardMediaPlayers.Provider value={{ ...mediaPlayers, parking: mediaParking }}>
        <BoardScreen roomClosed={roomClosed} onRoomClosed={setRoomClosed} fullscreenButton={fullscreenButton} />
      </BoardMediaPlayers.Provider>
    </div>
  );
}

function BoardScreen({ roomClosed, onRoomClosed, fullscreenButton }: {
  roomClosed: boolean;
  onRoomClosed: (closed: boolean) => void;
  fullscreenButton: ReactNode;
}) {
  const { roomCode } = useParams<{ roomCode: string }>();
  const { gameState, setGameState } = useGameStore();
  const [board, setBoard] = useState<Board | null>(null);
  const [buzzWinner, setBuzzWinner] = useState<{ playerName: string } | null>(null);
  const [roundSplash, setRoundSplash] = useState<{ index: number; name: string | null } | null>(null);
  const prevBuzzerState = useRef<string>('idle');
  const stopIntro = useRef<(() => void) | undefined>();
  useBoardImagePreload(board, gameState?.currentRoundIndex ?? 0, gameState?.activeQuestionId);

  useEffect(() => {
    function relay(command: import('@shared/mediaControls').MediaCommand) {
      if (command.mediaId === THEME_MEDIA_ID) {
        if (command.action === 'play') {
          stopIntro.current?.();
          stopIntro.current = playGameIntro();
        }
        return;
      }
      window.dispatchEvent(new CustomEvent('board-media-command', { detail: command }));
    }
    function report(event: Event) {
      if (!roomCode) return;
      socket.emit(SOCKET_EVENTS.HOST_MEDIA_STATUS, { roomCode, ...(event as CustomEvent<import('@shared/mediaControls').MediaPlaybackStatus>).detail });
    }
    socket.on(SOCKET_EVENTS.BOARD_MEDIA_COMMAND, relay);
    window.addEventListener('board-media-status', report);
    return () => {
      socket.off(SOCKET_EVENTS.BOARD_MEDIA_COMMAND, relay);
      window.removeEventListener('board-media-status', report);
    };
  }, [roomCode]);

  // Re-join the host:<roomCode> room after a socket reconnect (WiFi blip,
  // browser sleep, backend restart) so this board keeps receiving host-only state.
  useEffect(() => {
    if (!roomCode) return;
    function rejoin() { void emitHostSession(SOCKET_EVENTS.HOST_JOIN, { roomCode }).catch(console.error); }
    socket.on('connect', rejoin);
    return () => { socket.off('connect', rejoin); };
  }, [roomCode]);

  useEffect(() => {
    if (!roomCode) return;
    let previousPhase: GameState['phase'] | null = null;
    void emitHostSession(SOCKET_EVENTS.HOST_JOIN, { roomCode }).catch(console.error);
    socket.on(SOCKET_EVENTS.GAME_STATE, (state: GameState) => {
      if (state.phase === 'lobby') void preloadGameIntro().catch(() => {});
      if (previousPhase === 'lobby' && state.phase === 'playing' && !state.activeQuestionId) {
        stopIntro.current?.();
        stopIntro.current = playGameIntro();
      }
      if (state.phase === 'finished' || state.activeQuestionId || state.finalJeopardy) {
        stopIntro.current?.();
        stopIntro.current = undefined;
      }
      previousPhase = state.phase;
      setGameState(state);
      if (!board && state.boardId) {
        hostFetch(`${API}/boards/${state.boardId}`).then(r => r.json()).then(setBoard);
      }
      // Play sound when buzzers first open
      if (state.buzzerState === 'open' && prevBuzzerState.current !== 'open') {
        playBuzzerReady();
      }
      prevBuzzerState.current = state.buzzerState;
    });
    socket.on(SOCKET_EVENTS.BUZZ_WINNER, ({ playerName }: { playerName: string }) => {
      setBuzzWinner({ playerName });
      playBuzzIn();
      setTimeout(() => setBuzzWinner(null), 1500);
    });
    socket.on(SOCKET_EVENTS.SCORE_RESULT, ({ correct }: { correct: boolean }) => {
      if (!correct) playWrong();
    });
    socket.on(SOCKET_EVENTS.ROUND_CHANGED, ({ index, name }: { index: number; name: string | null }) => {
      setRoundSplash({ index, name });
      setTimeout(() => setRoundSplash(null), 3000);
    });
    socket.on(SOCKET_EVENTS.GAME_ENDED, () => { stopIntro.current?.(); onRoomClosed(true); });
    socket.emit(SOCKET_EVENTS.GET_STATE, { roomCode });
    return () => {
      stopIntro.current?.();
      socket.off('game:state');
      socket.off('buzz:winner');
      socket.off('score:result');
      socket.off('round:changed');
      socket.off('game:ended');
    };
  }, [roomCode, onRoomClosed]);

  useEffect(() => {
    if (gameState?.dailyDouble) playDailyDouble();
  }, [gameState?.activeQuestionId, !!gameState?.dailyDouble]);

  const cornerControl = fullscreenButton && (
    <div className="fixed bottom-2 right-2 z-40">{fullscreenButton}</div>
  );

  if (roomClosed) {
    return (
      <div className="min-h-screen bg-jeopardy-dark flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-4xl font-black text-jeopardy-gold mb-4">Room Closed</h1>
          <p className="text-gray-400">The host ended this game session.</p>
        </div>
        {cornerControl}
      </div>
    );
  }

  if (!gameState || !board) {
    return (
      <div className="min-h-screen bg-jeopardy-dark flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-4xl font-black text-jeopardy-gold mb-4">Connecting...</h1>
          <p className="text-gray-400">Room: {roomCode}</p>
        </div>
        {cornerControl}
      </div>
    );
  }

  if (gameState.phase === 'lobby') {
    return (
      <>
        <LobbyBoardScreen gameState={gameState} boardName={board.name} />
        {cornerControl}
      </>
    );
  }

  if (gameState.phase === 'finished') {
    return (
      <div className="min-h-screen bg-jeopardy-dark flex items-center justify-center py-12" style={{ fontFamily: 'Arial Black, Impact, sans-serif' }}>
        <Leaderboard gameState={gameState} />
        {cornerControl}
      </div>
    );
  }

  const answeredSet = new Set(gameState.answeredQuestions);
  const round = getRound(board, gameState);
  const showQuestion = gameState.activeQuestionId
    ? round.categories.flatMap(category => category.questions).find(question => question.id === gameState.activeQuestionId)
    : undefined;
  const roundComplete = isRoundComplete(board, gameState.answeredQuestions, gameState.currentRoundIndex);
  const isLastRound = gameState.currentRoundIndex >= board.rounds.length - 1;
  const isDDSplash = showQuestion?.isDailyDouble && gameState.dailyDouble != null && (
    !gameState.dailyDoubleRevealed || gameState.dailyDouble.stage !== 'ready'
  );

  return (
    <div className="min-h-screen bg-jeopardy-dark flex flex-col overflow-hidden" style={{ fontFamily: 'Arial Black, Impact, sans-serif' }}>
      {/* Final Jeopardy takes over the whole screen once it starts */}
      {gameState.finalJeopardy && <FinalBoardScreen gameState={gameState} onRecordingEnded={recordingId => socket.emit(SOCKET_EVENTS.HOST_FJ_RECORDING_ENDED, { roomCode, recordingId })} />}

      {/* Round splash — shown briefly when the host advances to a new round */}
      {roundSplash && !gameState.finalJeopardy && (
        <div className="fixed inset-0 z-40 flex flex-col items-center justify-center"
             style={{ background: 'linear-gradient(135deg, #060CE9 0%, #0A0A2E 100%)' }}>
          <div className="text-jeopardy-gold font-black dd-reveal text-center"
               style={{ fontSize: 'clamp(36px, 9vw, 110px)', textShadow: '4px 4px 0 #000, 0 0 40px rgba(255,215,0,0.5)', letterSpacing: '0.06em' }}>
            {roundSplash.name ?? `Round ${roundSplash.index + 1}`}
          </div>
        </div>
      )}

      {/* End-of-round interstitial — shown when the round is done but it isn't the last one */}
      {!gameState.finalJeopardy && !roundSplash && roundComplete && !isLastRound && !gameState.activeQuestionId && (
        <div className="fixed inset-0 z-30 flex flex-col items-center justify-center bg-jeopardy-dark/95">
          <div className="text-jeopardy-gold font-black text-4xl mb-4" style={{ textShadow: '2px 2px 0 #000' }}>
            End of {round.name ?? 'Round'}
          </div>
          <p className="text-gray-400 text-xl animate-pulse">Waiting for the host to start the next round…</p>
        </div>
      )}
      {/* Brief buzz announcement; the persistent card keeps the timer visible. */}
      {buzzWinner && (
        <div className="buzz-announcement" aria-hidden="true">
          <span className="buzzer-status__eyebrow">First buzz</span>
          <span className="buzz-announcement__name">{buzzWinner.playerName}</span>
        </div>
      )}

      {/* Daily Double splash — shown instead of clue until host reveals */}
      {isDDSplash && (
        <div className="fixed inset-0 z-40 flex flex-col items-center justify-center"
             style={{ background: 'linear-gradient(135deg, #060CE9 0%, #0A0A2E 100%)' }}>
          <div className="text-jeopardy-gold font-black dd-reveal"
               style={{ fontSize: 'clamp(48px, 12vw, 140px)', textShadow: '4px 4px 0 #000, 0 0 40px rgba(255,215,0,0.5)', letterSpacing: '0.08em' }}>
            DAILY
          </div>
          <div className="text-jeopardy-gold font-black dd-reveal"
               style={{ fontSize: 'clamp(48px, 12vw, 140px)', textShadow: '4px 4px 0 #000, 0 0 40px rgba(255,215,0,0.5)', letterSpacing: '0.08em', animationDelay: '0.15s' }}>
            DOUBLE!
          </div>
          <div className="mt-8 text-white text-xl font-bold opacity-60 animate-pulse">
            {showQuestion?.value}
          </div>
        </div>
      )}

      {/* Question overlay — shown only after the host reveals the clue */}
      {!gameState.finalJeopardy && showQuestion && !isDDSplash && (showQuestion.isDailyDouble ? gameState.dailyDoubleRevealed : gameState.clueVisible) && (
        <div className="fixed inset-0 bg-jeopardy-blue z-40 overflow-hidden flip-in">
          <div className={`board-clue-content ${showQuestion.isDailyDouble ? 'board-clue-content--solo' : ''}`}>
          <div className={`my-auto flex w-full shrink-0 flex-col items-center ${showQuestion.mediaType === 'image' ? 'board-clue-with-image' : ''} ${gameState.responseVisible ? 'board-clue-content--answered' : ''}`}>
          <div className="text-jeopardy-gold font-black text-2xl mb-4 tracking-widest">
            {showQuestion.value}
            {showQuestion.isDailyDouble && (
              <span className="ml-4 bg-yellow-400 text-black px-3 py-1 rounded text-xl">DAILY DOUBLE!</span>
            )}
          </div>

          {/* Media */}
          <QuestionClueMedia key={showQuestion.id} question={showQuestion} gameState={gameState} roomCode={roomCode!} />

          {/* Clue text */}
          <div className="text-white text-center text-3xl md:text-5xl font-black max-w-4xl leading-tight"
               style={{ textShadow: '2px 2px 0 #000' }}>
            {showQuestion.clue}
          </div>

          {/* Answer — shown when host clicks "Show Answer" */}
          {gameState.responseVisible && (
            <div className={`board-answer mt-8 fade-up bg-black/90 border-2 border-jeopardy-gold rounded-xl px-8 py-4 text-center w-full max-w-3xl ${['image', 'video', 'youtube'].includes(showQuestion.mediaType ?? '') ? `board-answer-overlay ${showQuestion.isDailyDouble ? 'board-answer-overlay--solo' : ''}` : ''}`}>
              <div className="text-gray-400 text-lg mb-1 uppercase tracking-widest">Answer</div>
              <div className="text-jeopardy-gold font-black text-2xl md:text-3xl whitespace-pre-line break-words" style={{ textShadow: '2px 2px 0 #000' }}>
                {showQuestion.response}
              </div>
              {showQuestion.responseMediaType && showQuestion.responseMediaUrl && (
                <div className={`board-answer-media board-answer-media--${showQuestion.responseMediaType}`}>
                  <ResponseMedia {...showQuestion} autoPlay controlId={`${showQuestion.id}:response`} />
                </div>
              )}
            </div>
          )}

          </div>
          </div>

          <BoardBuzzerDock gameState={gameState} />
        </div>
      )}

      {/* Board grid */}
      <div className="flex-1 grid" style={{
        gridTemplateColumns: `repeat(${round.categories.length}, 1fr)`,
        gap: '4px',
        padding: '4px',
      }}>
        {/* Category headers */}
        {round.categories.map(cat => (
          <div
            key={cat.id}
            className="bg-jeopardy-blue border-4 border-black text-jeopardy-gold font-black text-center flex items-center justify-center p-2"
            style={{ minHeight: '80px', fontSize: 'clamp(10px, 1.5vw, 20px)', textTransform: 'uppercase', textShadow: '1px 1px 0 #000' }}
          >
            {cat.name || 'CATEGORY'}
          </div>
        ))}

        {/* Question cells */}
        {round.pointValues.map(pv => (
          round.categories.map(cat => {
            const q = cat.questions.find(q => q.value === pv);
            const isAnswered = q ? answeredSet.has(q.id) : false;
            return (
              <div
                key={`${cat.id}-${pv}`}
                className={`border-4 border-black flex items-center justify-center font-black text-center
                  ${isAnswered ? 'bg-jeopardy-dark text-gray-800' : 'bg-jeopardy-blue text-jeopardy-gold'}`}
                style={{ fontSize: 'clamp(18px, 3vw, 48px)', textShadow: isAnswered ? 'none' : '2px 2px 0 #000', minHeight: '60px' }}
              >
                {isAnswered ? '' : pv}
              </div>
            );
          })
        ))}
      </div>

      {/* Score bar */}
      <div role="group" aria-label="Player scores" className="bg-black border-t-4 border-jeopardy-gold flex">
        <div className="flex min-w-0 flex-1">
          {getCompetitors(gameState).map(player => (
            <div
              key={player.id}
              className="min-w-0 flex-1 text-center py-2 border-r border-gray-700 last:border-0"
              style={{ borderBottomColor: player.color, borderBottomWidth: 4 }}
            >
              <div className="text-white font-bold text-sm truncate px-2">{player.name}</div>
              <div
                className="font-black text-xl"
                style={{ color: player.score < 0 ? '#ef4444' : '#FFD700' }}
              >
                {formatScore(player.score)}
              </div>
            </div>
          ))}
          {gameState.players.length === 0 && (
            <div className="flex-1 text-center py-2 text-gray-600 text-sm">No players yet</div>
          )}
        </div>
        {fullscreenButton && (
          <div className="flex shrink-0 items-center border-b-4 border-l border-b-jeopardy-gold border-l-white/10 px-2">
            {fullscreenButton}
          </div>
        )}
      </div>
    </div>
  );
}
