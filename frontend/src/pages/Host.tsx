import { hostFetch } from '../lib/hostAuth';
import { emitHostSession } from '../lib/hostSessionAuth';
import { THEME_MEDIA_ID } from '@shared/mediaControls';
import BoardMediaControls from '../components/host/BoardMediaControls';
import AddPlayerForm from '../components/host/AddPlayerForm';
import HostLobby from '../components/host/HostLobby';
import TeamsPanel from '../components/host/TeamsPanel';
import LobbyRulesScript from '../components/host/LobbyRulesScript';
import PlayerJoinUrlSetting from '../components/host/PlayerJoinUrlSetting';
import { getCompetitor, playerLabel } from '@shared/competitors';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { socket } from '../socket';
import { useGameStore } from '../store/gameStore';
import type { Board, GameState, Question } from '@shared/types';
import { SOCKET_EVENTS } from '@shared/socketEvents';
import HostFinalPanel from '../components/final/HostFinalPanel';
import DDHostPanel from '../components/dailydouble/DDHostPanel';
import Leaderboard from '../components/shared/Leaderboard';
import { getRound, isRoundComplete } from '../utils/rounds';
import { PLAYER_COLORS } from '../utils/colors';
import { hasPendingAnswer } from '@shared/questionFlow';
import { getQuestionShortcut, ignoresHostShortcut } from '../utils/questionShortcuts';
import { playerJoinUrl } from '@shared/joinUrl';
import ShareLink from '../components/host/ShareLink';
import BoardGrid from '../components/host/BoardGrid';
import ActiveQuestionPanel from '../components/host/ActiveQuestionPanel';
import QuestionCountdown from '../components/host/QuestionCountdown';
import BuzzerStatus from '../components/shared/BuzzerStatus';
import AnswerTimeSetting from '../components/host/AnswerTimeSetting';
import PlayersTab from '../components/host/PlayersTab';
import LogTab from '../components/host/LogTab';
import StatsTab from '../components/host/StatsTab';
import { getHostRoom, saveHostRoom, clearHostRoom } from '../lib/hostRoom';

import CluePicker from '../components/host/CluePicker';
import { useMobileHost } from '../hooks/useMobileHost';
import { hostStage, type HostCommand } from '@shared/hostStage';

const API = '/api';

export default function Host() {
  const { boardId } = useParams<{ boardId: string }>();
  return boardId ? <HostSession key={boardId} boardId={boardId} /> : null;
}

function HostSession({ boardId }: { boardId: string }) {
  const navigate = useNavigate();
  const gameLog = useGameStore(store => store.gameLog);
  const addLog = useGameStore(store => store.addLog);
  const clearLog = useGameStore(store => store.clearLog);
  const [gameState, setGameState] = useState<GameState | null>(null);
  const roomCode = gameState?.roomCode;
  const [board, setBoard] = useState<Board | null>(null);
  const mobile = useMobileHost();
  const screenRef = useRef<HTMLDivElement>(null);
  const gameMenu = useRef<HTMLDetailsElement>(null);
  const [browsing, setBrowsing] = useState(false);
  const [showingPlayers, setShowingPlayers] = useState(false);
  const [showTestBuzzers, setShowTestBuzzers] = useState(false);
  const [connection, setConnection] = useState<'disconnected' | 'syncing' | 'ready' | 'closed'>('disconnected');
  const ready = connection === 'ready';
  const [commandPending, setCommandPending] = useState(false);
  const [commandMessage, setCommandMessage] = useState('');
  const pendingCommand = useRef<symbol>();
  const restorePicker = useRef<{ category: string; top: number }>();
  const reconnectRoom = useRef<() => void>();
  const activeQ = gameState?.activeQuestionId && board
    ? getRound(board, gameState).categories.flatMap(category => category.questions)
      .find(question => question.id === gameState.activeQuestionId) ?? null
    : null;
  const active = !!activeQ || !!gameState?.finalJeopardy;
  const [addPlayerName, setAddPlayerName] = useState('');
  const [renamingPlayerId, setRenamingPlayerId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState('');
  const [hostError, setHostError] = useState('');
  const [sessionNotice, setSessionNotice] = useState('');
  const [tab, setTab] = useState<'players' | 'log' | 'stats'>('players');

  useEffect(() => {
    hostFetch(`${API}/boards/${boardId}`).then(r => {
      if (!r.ok) throw new Error('Board unavailable');
      return r.json();
    }).then(setBoard).catch(error => setHostError(error.message));
    let savedRoom = new URLSearchParams(window.location.search).get('room') ?? getHostRoom(boardId);

    let disposed = false;
    let attempt = 0;
    let roomClosed = false;
    function disconnect() {
      attempt++;
      if (!roomClosed) setConnection('disconnected');
      if (pendingCommand.current) setCommandMessage('Connection lost. Check the game state before retrying.');
      pendingCommand.current = undefined;
      setCommandPending(false);
    }
    function startSession() {
      if (roomClosed) return;
      disconnect();
      setConnection('syncing');
      const request = attempt;
      const isCurrent = () => !disposed && request === attempt && socket.connected;
      return emitHostSession(SOCKET_EVENTS.HOST_CREATE, { boardId, roomCode: savedRoom ?? undefined }, isCurrent)
        .catch(error => { if (isCurrent()) setHostError(error.message); });
    }
    reconnectRoom.current = startSession;

    function receiveState(state: GameState) {
      if (state.roomCode !== savedRoom) return;
      setGameState(state);
      if (state.phase !== 'playing') setShowTestBuzzers(false);
    }
    function receiveError({ message }: { message: string }) { setHostError(message); }
    function roomEnded({ roomCode: endedRoom }: { roomCode: string }) {
      if (endedRoom !== savedRoom) return;
      roomClosed = true;
      setConnection('closed');
    }
    socket.on(SOCKET_EVENTS.GAME_ENDED, roomEnded);
    socket.on('error', receiveError);
    socket.on('disconnect', disconnect);
    socket.on(SOCKET_EVENTS.GAME_STATE, receiveState);
    socket.on(SOCKET_EVENTS.BUZZ_WINNER, ({ playerName }: { playerName: string }) => {
      addLog({ type: 'buzz', msg: `${playerName} buzzed in`, player: playerName });
    });
    socket.on(SOCKET_EVENTS.HOST_CREATED, ({ roomCode: rc, state, resumed }: { roomCode: string; state: GameState; resumed?: boolean }) => {
      if (state.boardId !== boardId) return;
      setSessionNotice(savedRoom && !resumed ? 'The previous room is no longer available. A new game has been started.' : '');
      savedRoom = rc;
      setConnection('ready');
      setHostError('');
      saveHostRoom(boardId, rc);
      setGameState(state);
      if (!resumed || state.phase !== 'playing') setShowTestBuzzers(false);
      if (!resumed) {
        clearLog();
        addLog({ type: 'open', msg: 'Game session started' });
      }
    });
    socket.on(SOCKET_EVENTS.FJ_HOST_LOG, ({ msg }: { msg: string }) => {
      addLog({ type: 'fj', msg });
    });
    socket.on('connect', startSession);
    // Defer until after React's StrictMode effect cleanup/replay so a fresh
    // mount on an already-connected socket creates only one room.
    if (socket.connected) queueMicrotask(() => { if (!disposed) startSession(); });

    return () => {
      disposed = true;
      socket.off('error', receiveError);
      socket.off(SOCKET_EVENTS.GAME_ENDED, roomEnded);
      socket.off('disconnect', disconnect);
      reconnectRoom.current = undefined;
      socket.off('connect', startSession);
      socket.off(SOCKET_EVENTS.GAME_STATE, receiveState);
      socket.off('buzz:winner');
      socket.off('host:created');
      socket.off('fj:host-log');
    };
  }, [boardId]);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!mobile || !viewport) return;
    function resize() {
      if (viewport!.scale === 1) screenRef.current?.style.setProperty('--host-viewport-height', `${viewport!.height}px`);
    }
    resize();
    viewport.addEventListener('resize', resize);
    return () => viewport.removeEventListener('resize', resize);
  }, [mobile, active]);

  useLayoutEffect(() => {
    if (!mobile || active || !restorePicker.current) return;
    const { category, top } = restorePicker.current;
    restorePicker.current = undefined;
    window.scrollTo(0, top);
    [...(screenRef.current?.querySelectorAll<HTMLButtonElement>('[data-category-id]') ?? [])]
      .find(button => button.dataset.categoryId === category)?.focus({ preventScroll: true });
  }, [mobile, active]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
          ignoresHostShortcut(event.target)) return;
      if (!ready || commandPending || showingPlayers || browsing) return;
      if (!gameState?.activeQuestionId || gameState.phase === 'finished' || gameState.finalJeopardy || !activeQ) return;
      if (activeQ.isDailyDouble) {
        if (!gameState.dailyDouble && (event.code === 'Space' || event.key === ' ')) {
          event.preventDefault();
          activateDD();
        }
        return;
      }
      const action = getQuestionShortcut(event, gameState);
      if (!action) return;
      event.preventDefault();
      if (action === 'reveal') revealClue();
      else if (action === 'open') enableBuzzer();
      else if (action === 'response') showAnswer();
      else if (action === 'close') closeQuestion();
      else if (action === 'correct' && gameState.buzzedPlayerId) awardPoints(gameState.buzzedPlayerId, true);
      else if (action === 'wrong' && gameState.buzzedPlayerId) markWrongAndReopen(gameState.buzzedPlayerId);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gameState, activeQ, roomCode, ready, commandPending, showingPlayers, browsing]);

  if (!board || !gameState || !roomCode) {
    return <div className="flex items-center justify-center h-screen text-gray-400">{hostError || 'Starting game session…'}</div>;
  }

  const answered = new Set(gameState.answeredQuestions);
  const round = getRound(board, gameState);
  const isLastRound = gameState.currentRoundIndex >= board.rounds.length - 1;
  const roundComplete = isRoundComplete(board, gameState.answeredQuestions, gameState.currentRoundIndex);

  function getCatName(q: Question): string {
    return round.categories.find(c => c.questions.some(cq => cq.id === q.id))?.name ?? '';
  }

  function emitWhileReady(event: string, payload: object, ack?: (result: { ok: boolean; error?: string }) => void) {
    if (!ready || !socket.connected) return;
    if (ack) socket.emit(event, { roomCode, ...payload }, ack);
    else socket.emit(event, { roomCode, ...payload });
  }

  const runCommand: HostCommand = (event, payload = {}, onSuccess) => {
    if (!ready || !socket.connected || pendingCommand.current) return;
    const request = Symbol();
    pendingCommand.current = request;
    setCommandPending(true);
    setCommandMessage('Applying action…');
    setHostError('');
    socket.volatile.timeout(5000).emit(event, { roomCode, ...payload, expectedHostStage: hostStage(gameState) },
      (error: Error | null, result?: { ok: boolean; error?: string }) => {
        if (pendingCommand.current !== request) return;
        pendingCommand.current = undefined;
        setCommandPending(false);
        setCommandMessage('');
        if (error) {
          setCommandMessage('Action was not confirmed. Check the synced game state before retrying.');
          reconnectRoom.current?.();
        } else if (!result?.ok) {
          setHostError(result?.error ?? 'Could not apply that action.');
        } else {
          if ((event === SOCKET_EVENTS.HOST_SCORE && 'outcome' in payload) || event === SOCKET_EVENTS.HOST_WRONG_REOPEN || event === SOCKET_EVENTS.HOST_FJ_JUDGE) {
            setCommandMessage('Judgment recorded');
          }
          onSuccess?.();
        }
      });
  };

  function openQuestion(q: Question) {
    if (!gameState || hasPendingAnswer(gameState) || gameState.dailyDouble) return;
    const category = round.categories.find(item => item.questions.some(question => question.id === q.id));
    if (mobile && category && !active) restorePicker.current = { category: category.id, top: window.scrollY };
    if (mobile && category && restorePicker.current) restorePicker.current.category = category.id;
    runCommand(SOCKET_EVENTS.HOST_OPEN_QUESTION, { questionId: q.id, isDailyDouble: !!q.isDailyDouble }, () => {
      setBrowsing(false);
      addLog({ type: q.isDailyDouble ? 'dd' : 'open', msg: `Selected ${q.value} — ${getCatName(q)}` });
    });
  }

  function activateDD() {
    runCommand(SOCKET_EVENTS.HOST_ACTIVATE_DD, { boardHighValue: Math.max(...round.pointValues) },
      () => addLog({ type: 'dd', msg: 'Daily Double activated' }));
  }

  function revealDD() {
    runCommand(SOCKET_EVENTS.HOST_REVEAL_DD, {}, () => addLog({ type: 'dd', msg: 'Daily Double clue revealed' }));
  }

  function closeQuestion() {
    if (!gameState || hasPendingAnswer(gameState)) return;
    const label = activeQ ? `${activeQ.value} — ${getCatName(activeQ)}` : 'question';
    runCommand(SOCKET_EVENTS.HOST_CLOSE_QUESTION, {}, () => {
      addLog({ type: 'close', msg: `Closed ${label}` });
    });
  }

  function revealClue() {
    runCommand(SOCKET_EVENTS.HOST_REVEAL_CLUE);
  }

  function enableBuzzer() {
    if (!gameState || hasPendingAnswer(gameState)) return;
    runCommand(SOCKET_EVENTS.HOST_ENABLE_BUZZER);
  }

  function lockBuzzer() {
    runCommand(SOCKET_EVENTS.HOST_LOCK_BUZZER);
  }

  function resetBuzzer() {
    runCommand(SOCKET_EVENTS.HOST_RESET_BUZZER);
  }

  function showAnswer() {
    runCommand(SOCKET_EVENTS.HOST_SHOW_RESPONSE);
  }

  function awardPoints(playerId: string, correct: boolean) {
    const isDD = !!activeQ?.isDailyDouble && gameState!.dailyDouble?.stage === 'ready';
    const value = isDD ? (gameState!.dailyDouble!.wager ?? 0) : (activeQ?.value ?? 0);
    const delta = correct ? value : -value;
    const player = getCompetitor(gameState!, playerId);
    runCommand(SOCKET_EVENTS.HOST_SCORE, { playerId, delta, outcome: correct ? 'correct' : 'wrong', isDailyDouble: isDD },
      () => addLog({ type: correct ? 'correct' : 'wrong', msg: `${player?.name} answered ${correct ? 'correctly' : 'incorrectly'} (${correct ? '+' : '−'}${value})`, player: player?.name }));
  }

  function markWrongAndReopen(playerId: string) {
    const value = activeQ?.value ?? 0;
    const player = getCompetitor(gameState!, playerId);
    runCommand(SOCKET_EVENTS.HOST_WRONG_REOPEN, { playerId, delta: -value },
      () => addLog({ type: 'wrong', msg: `${player?.name ?? 'Player'} answered wrong (-${value})`, player: player?.name }));
  }

  function adjustScore(playerId: string, delta: number) {
    const player = getCompetitor(gameState!, playerId);
    runCommand(SOCKET_EVENTS.HOST_SCORE, { playerId, delta }, () =>
      addLog({ type: 'score', msg: `${player?.name} score adjusted ${delta > 0 ? '+' : ''}${delta}`, player: player?.name }));
  }

  function addPlayer() {
    if (!addPlayerName.trim()) return;
    const color = PLAYER_COLORS[(gameState?.players.length ?? 0) % PLAYER_COLORS.length];
    emitWhileReady(SOCKET_EVENTS.HOST_ADD_PLAYER, { name: addPlayerName.trim(), color });
    setAddPlayerName('');
  }

  function removePlayer(playerId: string) {
    emitWhileReady(SOCKET_EVENTS.HOST_REMOVE_PLAYER, { playerId });
  }

  function startRenamePlayer(player: { id: string; name: string }) {
    setRenamingPlayerId(player.id);
    setRenameValue(player.name);
    setRenameError('');
  }

  function cancelRenamePlayer() {
    setRenamingPlayerId(null);
    setRenameError('');
  }

  function saveRenamePlayer(playerId: string) {
    const trimmed = renameValue.trim();
    if (!trimmed) { setRenameError('Name cannot be empty'); return; }
    emitWhileReady(SOCKET_EVENTS.HOST_RENAME_PLAYER, { playerId, newName: trimmed }, (res: { ok: boolean; error?: string }) => {
      if (res.ok) {
        setRenamingPlayerId(null);
        setRenameError('');
      } else {
        setRenameError(res.error ?? 'Could not rename');
      }
    });
  }

  function startFinalJeopardy() {
    const totalQuestions = board!.rounds.reduce((n, r) => n + r.categories.reduce((n2, c) => n2 + c.questions.length, 0), 0);
    const remaining = totalQuestions - gameState!.answeredQuestions.length;
    if (remaining > 0 && !confirm(`${remaining} clue(s) haven't been played yet. Start Final Jeopardy anyway?`)) return;
    gameMenu.current?.removeAttribute('open');
    runCommand(SOCKET_EVENTS.HOST_FJ_START);
  }

  function nextRound() {
    gameMenu.current?.removeAttribute('open');
    runCommand(SOCKET_EVENTS.HOST_NEXT_ROUND);
  }

  function endGame() {
    if (!confirm('End the game and show the leaderboard?')) return;
    gameMenu.current?.removeAttribute('open');
    runCommand(SOCKET_EVENTS.HOST_END_GAME);
  }

  function resumeGame() {
    runCommand(SOCKET_EVENTS.HOST_RESUME_GAME);
  }

  function closeRoom() {
    if (!confirm('Close this room? This ends the session for everyone and cannot be undone.')) return;
    gameMenu.current?.removeAttribute('open');
    runCommand(SOCKET_EVENTS.HOST_END, {}, () => {
      clearHostRoom(boardId);
      navigate('/');
    });
  }
  const boardUrl = `${window.location.origin}/board/${roomCode}`;
  const buzzUrl = playerJoinUrl(roomCode, gameState.settings.playerJoinBaseUrl || window.location.origin);
  const qrUrl = `${window.location.origin}/qr/${roomCode}${gameState.settings.playerJoinBaseUrl ? `?baseUrl=${encodeURIComponent(gameState.settings.playerJoinBaseUrl)}` : ''}`;

  // Per-player stats come from the server (survives refresh, includes early buzzes)
  const playerStats = gameState.players.map(p => ({
    ...p,
    name: playerLabel(gameState, p.id),
    score: getCompetitor(gameState, p.id)?.score ?? 0,
    correct: p.stats?.correct ?? 0,
    wrong: p.stats?.wrong ?? 0,
    buzzes: p.stats?.buzzes ?? 0,
    earlyBuzzes: p.stats?.earlyBuzzes ?? 0,
  })).sort((a, b) => b.score - a.score);

  function setLockout(ms: number) {
    emitWhileReady(SOCKET_EVENTS.HOST_SET_LOCKOUT, { ms });
  }

  const lobby = gameState.phase === 'lobby';
  const finished = gameState.phase === 'finished';
  const canAdvance = gameState.phase === 'playing' && !gameState.clueVisible && !gameState.dailyDouble && !gameState.finalJeopardy;
  const showFinal = canAdvance && !!board.finalJeopardy;
  const roundAction = canAdvance && roundComplete && (!isLastRound || showFinal);
  const canBrowse = !!activeQ && !gameState.clueVisible && !gameState.dailyDouble && !gameState.finalJeopardy;
  const showingClue = mobile && active && !(browsing && canBrowse) && !showingPlayers;
  const showingBoard = !lobby && !finished && (!mobile || (!showingClue && !showingPlayers));
  const liveView = showingClue || (mobile && active && showingPlayers);
  const commandsDisabled = !ready || commandPending;
  const membershipLocked = gameState.mode === 'teams' && !lobby;
  const addPlayerProps = { value: addPlayerName, onChange: setAddPlayerName, onAdd: addPlayer };
  const playersProps = {
    gameState,
    roomCode,
    teamMode: gameState.mode === 'teams',
    membershipLocked,
    players: gameState.players,
    renamingPlayerId,
    renameValue,
    onRenameValueChange: setRenameValue,
    renameError,
    onStartRename: startRenamePlayer,
    onCancelRename: cancelRenamePlayer,
    onSaveRename: saveRenamePlayer,
    onAdjustScore: adjustScore,
    onRemovePlayer: removePlayer,
  };
  const cluePanel = gameState.finalJeopardy ? (
    <HostFinalPanel roomCode={roomCode} gameState={gameState} board={board} runCommand={runCommand} shortcutsEnabled={!showingPlayers}
      mediaControls={<BoardMediaControls board={board} gameState={gameState} roomCode={roomCode} />} />
  ) : activeQ?.isDailyDouble && gameState.dailyDouble ? (
    <DDHostPanel
      roomCode={roomCode}
      gameState={gameState}
      activeQ={activeQ}
      runCommand={runCommand}
      shortcutsEnabled={!showingPlayers}
      onAward={awardPoints}
      onReveal={revealDD}
      onShowAnswer={showAnswer}
      onClose={closeQuestion}
      category={getCatName(activeQ)}
      mediaControls={<BoardMediaControls board={board} gameState={gameState} roomCode={roomCode} />}
    />
  ) : activeQ ? (
    <ActiveQuestionPanel
      key={activeQ.id}
      category={getCatName(activeQ)}
      statusContent={<>
        <QuestionCountdown gameState={gameState} />
        {(gameState.buzzerState === 'open' || hasPendingAnswer(gameState)) && <BuzzerStatus gameState={gameState} />}
      </>}
      mediaControls={<BoardMediaControls board={board} gameState={gameState} roomCode={roomCode} />}
      activeQ={activeQ}
      clueVisible={gameState.clueVisible}
      readingClue={!!gameState.clueRecordingId}
      playingClip={!!gameState.clueAudioPlaybackId}
      onRevealClue={activeQ.isDailyDouble ? activateDD : revealClue}
      responseVisible={gameState.responseVisible}
      buzzerState={gameState.buzzerState}
      buzzWinner={gameState.buzzedPlayerName}
      buzzWinnerId={gameState.buzzedPlayerId}
      players={gameState.players}
      buzzLockouts={gameState.buzzLockouts}
      buzzHistory={gameState.buzzHistory}
      collectingBuzzes={!!gameState.buzzWindow}
      buzzedPlayerId={gameState.buzzedPlayerId}
      onShowAnswer={showAnswer}
      onEnableBuzzer={enableBuzzer}
      onLockBuzzer={lockBuzzer}
      onResetBuzzer={resetBuzzer}
      onAward={awardPoints}
      onMarkWrong={markWrongAndReopen}
      onClose={closeQuestion}
      onCancel={mobile && !hasPendingAnswer(gameState) ? () => runCommand(SOCKET_EVENTS.HOST_CANCEL_QUESTION) : undefined}
    />
  ) : null;

  return (
    <div ref={screenRef} data-active={liveView} data-lobby={lobby} className="host-screen min-h-screen bg-gray-950 flex flex-col text-white">
      <header className="host-header bg-gray-900 border-b border-gray-700 px-3 py-2 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="truncate text-base lg:text-xl font-bold text-jeopardy-gold">{board.name}</h1>
          <div className="flex flex-wrap gap-x-2 text-xs text-slate-300">
            <span>{lobby ? 'Lobby' : `Round ${gameState.currentRoundIndex + 1} of ${board.rounds.length}`}</span>
            {!lobby && <span className="whitespace-nowrap">Room <strong className="text-white">{roomCode}</strong></span>}
            <span role="status" className={ready ? 'text-emerald-300' : 'text-amber-300'}>
              {{ closed: 'Room closed', ready: 'Connected', syncing: 'Syncing game…', disconnected: 'Disconnected' }[connection]}
            </span>
          </div>
        </div>
        <div className="relative flex shrink-0 items-center gap-2">
          {connection === 'closed' ? <button className="btn-ghost px-2 text-sm" onClick={() => {
            clearHostRoom(boardId);
            navigate('/');
          }}>Dashboard</button> : !ready && (!socket.connected || hostError) && <button className="btn-ghost px-2 text-sm"
            onClick={() => socket.connected ? reconnectRoom.current?.() : socket.connect()}>Reconnect</button>}
          {mobile && (showingPlayers || (active && browsing)) && <button className="btn-ghost px-2 text-sm"
            onClick={() => { setShowingPlayers(false); setBrowsing(false); }}>{active ? 'Back to clue' : 'Back to board'}</button>}
          <details ref={gameMenu} className="host-menu group">
            <summary className="inline-flex min-h-12 list-none touch-manipulation items-center gap-2.5 whitespace-nowrap rounded-lg border border-slate-500 bg-slate-800 px-3 text-sm font-bold hover:bg-slate-700 group-open:border-jeopardy-gold [&::-webkit-details-marker]:hidden">
              Game menu
              <span aria-hidden="true" className="size-2 rotate-45 border-b-2 border-r-2 border-current group-open:-rotate-[135deg]" />
            </summary>
            <div className="host-menu-content absolute right-0 top-full z-20 mt-1 w-80 max-w-[calc(100vw-1.5rem)] space-y-3 rounded-lg border border-slate-600 p-3 shadow-xl">
              {!lobby && !finished && mobile && !showingPlayers && <button className="btn-ghost w-full text-sm" onClick={() => {
                gameMenu.current?.removeAttribute('open');
                setShowingPlayers(true);
              }}>Players &amp; scores</button>}
              {!lobby && <>
                <div className="grid grid-cols-2 gap-2">
                  <a href={boardUrl} target="_blank" rel="noopener" className="btn-ghost inline-flex min-h-12 items-center justify-center px-2 text-center text-sm">📺 Board View</a>
                  <button className="btn-ghost inline-flex min-h-12 items-center justify-center px-2 text-center text-sm" disabled={!ready} onClick={() =>
                    emitWhileReady(SOCKET_EVENTS.HOST_MEDIA_COMMAND, { mediaId: THEME_MEDIA_ID, action: 'play' })}>Play theme</button>
                </div>
                <ShareLink label="Projector board link" url={boardUrl} />
                <ShareLink label="Player buzzer link" url={buzzUrl} open />
                <ShareLink label="Projector QR code" url={qrUrl} open />
              </>}
              {!lobby && !finished && <>
                <details className="host-disclosure">
                  <summary className="w-full text-sm font-bold">Player tools</summary>
                  <fieldset disabled={!ready} className="min-w-0 space-y-3">
                    {!membershipLocked && <fieldset disabled={commandPending} className="min-w-0">
                      <AddPlayerForm id="live-player-name" {...addPlayerProps} />
                    </fieldset>}
                    <div>
                      <label className="flex min-h-12 cursor-pointer touch-manipulation items-center justify-between gap-3 rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 text-sm font-bold has-[:disabled]:cursor-default has-[:disabled]:opacity-60 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-jeopardy-gold">
                        <span>Show test buzzers</span>
                        <input type="checkbox" role="switch" className="peer sr-only" checked={showTestBuzzers}
                          onChange={event => setShowTestBuzzers(event.target.checked)}
                          aria-describedby={showTestBuzzers ? 'live-test-buzzers-help' : undefined} />
                        <span aria-hidden="true" className="relative h-6 w-11 shrink-0 rounded-full bg-slate-600 after:absolute after:left-1 after:top-1 after:size-4 after:rounded-full after:bg-white after:content-[''] peer-checked:bg-jeopardy-gold peer-checked:after:translate-x-5 peer-checked:after:bg-jeopardy-dark" />
                      </label>
                      {showTestBuzzers && <p id="live-test-buzzers-help" className="mt-1 text-xs text-gray-400">
                        Simulated buzzes affect game stats and scoring.
                      </p>}
                    </div>
                  </fieldset>
                </details>
                <LobbyRulesScript initiallyOpen={false} />
              </>}
              <fieldset disabled={!ready} className="min-w-0 space-y-2 border-t border-slate-700 pt-3">
                <label className="flex items-center justify-between gap-2 text-sm">
                  Early-buzz lockout
                  <select className="input-field w-auto text-sm" value={gameState.settings.lockoutMs} onChange={event => setLockout(Number(event.target.value))}>
                    <option value={0}>Off</option><option value={250}>250ms</option><option value={500}>500ms</option><option value={1000}>1000ms</option>
                  </select>
                </label>
                <AnswerTimeSetting seconds={gameState.settings.answerTimeS ?? 10} onChange={seconds => emitWhileReady(SOCKET_EVENTS.HOST_SET_ANSWER_TIME, { seconds })} />
                <AnswerTimeSetting label="Daily Double time" max={300} seconds={gameState.settings.dailyDoubleTimeS ?? 15}
                  onChange={seconds => emitWhileReady(SOCKET_EVENTS.HOST_SET_DD_TIME, { seconds })} />
                {lobby && <details className="host-disclosure text-sm">
                  <summary>Player join URL settings</summary>
                  <PlayerJoinUrlSetting roomCode={roomCode} baseUrl={gameState.settings.playerJoinBaseUrl} />
                </details>}
              </fieldset>
              {canAdvance && !roundAction && (!isLastRound || showFinal) && <div className="flex flex-wrap gap-2 border-t border-slate-700 pt-3">
                {!isLastRound && <button className="btn-ghost text-sm" disabled={commandsDisabled} onClick={nextRound}>Next Round →</button>}
                {showFinal && <button className="btn-ghost text-sm" disabled={commandsDisabled} onClick={startFinalJeopardy}>Start Final Jeopardy</button>}
              </div>}
              <div className="flex flex-wrap gap-2 border-t border-slate-700 pt-3">
                {!lobby && !finished && <button className="btn-danger text-sm" disabled={commandsDisabled} onClick={endGame}>End Game</button>}
                <button className="btn-ghost text-sm" disabled={commandsDisabled} onClick={closeRoom}>Close Room</button>
              </div>
            </div>
          </details>
        </div>
      </header>

      {hostError && <p role="alert" className="bg-red-950 text-red-200 px-3 py-2 text-sm">{hostError}</p>}
      {sessionNotice && !hostError && !commandMessage && <p role="status" className="bg-gray-900 text-jeopardy-gold px-3 py-2 text-sm">{sessionNotice}</p>}
      {commandMessage && <p role="status" className="host-action-message bg-slate-900 px-3 py-1 text-sm">{commandMessage}</p>}

      {finished ? (
        <main className="flex-1 overflow-auto p-4 lg:p-8">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-bold text-jeopardy-gold">Game ended</h2>
            <button className="btn-ghost" disabled={commandsDisabled} onClick={resumeGame}>Resume</button>
          </div>
          <Leaderboard gameState={gameState} />
        </main>
      ) : lobby ? (
        <HostLobby key={roomCode} gameState={gameState} roomCode={roomCode} ready={ready}
          boardUrl={boardUrl} buzzUrl={buzzUrl} qrUrl={qrUrl} playersProps={playersProps} addPlayerProps={addPlayerProps}
          onPlayTheme={() => emitWhileReady(SOCKET_EVENTS.HOST_MEDIA_COMMAND, { mediaId: THEME_MEDIA_ID, action: 'play' })}
          onPractice={action => emitWhileReady(SOCKET_EVENTS.HOST_LOBBY_BUZZER, { action }, result => {
            setHostError(result.ok ? '' : result.error ?? 'Could not update buzzer test');
          })} />
      ) : (
        <main className="host-main flex flex-1 flex-col lg:flex-row overflow-hidden">
          <div hidden={!showingBoard} className="flex-1 min-w-0 overflow-auto p-3">
            {roundAction && <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg bg-slate-800 p-3">
              <p className="font-bold">{round.name || 'Round'} complete</p>
              <button className="btn-primary" disabled={commandsDisabled} onClick={isLastRound ? startFinalJeopardy : nextRound}>
                {isLastRound ? 'Start Final Jeopardy' : 'Next Round →'}
              </button>
            </div>}
            {mobile ? <CluePicker key={round.id} round={round} answered={answered} activeQuestionId={gameState.activeQuestionId}
              disabled={commandsDisabled} onOpenQuestion={openQuestion} /> : <BoardGrid round={round} answered={answered}
              activeQuestionId={gameState.activeQuestionId} onOpenQuestion={openQuestion} disabled={commandsDisabled} />}
          </div>

          <div hidden={mobile && !showingClue && !showingPlayers} className="host-console w-full lg:w-1/3 shrink-0 min-w-0 bg-gray-900 lg:border-l border-gray-700">
            <div hidden={mobile && !showingClue} className="host-console-panel p-4 border-b border-gray-700">
              {mobile && canBrowse && <button className="px-3 text-left text-sm text-slate-200" onClick={() => setBrowsing(true)}>← Choose a different clue</button>}
              <fieldset disabled={commandsDisabled} className="host-console-actions min-w-0">
                {cluePanel ?? <p className="text-slate-300">Select a card to preview its clue and answer.</p>}
              </fieldset>
            </div>

            <section hidden={mobile && !showingPlayers} aria-label="Game information" className="host-roster">
              <div className="flex border-b border-gray-700">
                {(['players', 'log', 'stats'] as const).map(item => (
                  <button key={item} type="button" aria-pressed={tab === item} onClick={() => setTab(item)}
                    className={`min-h-11 flex-1 px-2 text-sm font-bold capitalize ${tab === item ? 'text-jeopardy-gold border-b-2 border-jeopardy-gold bg-gray-800' : 'text-slate-300'}`}>
                    {item}
                  </button>
                ))}
              </div>
              <div className="p-3">
                {tab === 'players' && <fieldset disabled={commandsDisabled} className="min-w-0">
                  <TeamsPanel gameState={gameState} roomCode={roomCode} /><PlayersTab {...playersProps} showTestBuzzers={showTestBuzzers} />
                </fieldset>}
                {tab === 'log' && <LogTab gameLog={gameLog} onClearLog={clearLog} />}
                {tab === 'stats' && <StatsTab playerStats={playerStats} answeredQuestionsCount={gameState.answeredQuestions.length} gameLog={gameLog} />}
              </div>
            </section>
          </div>
        </main>
      )}
    </div>
  );
}
