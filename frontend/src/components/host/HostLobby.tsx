import { useState, type ComponentProps } from 'react';
import { getStartGameBlocker } from '@shared/lobby';
import { SOCKET_EVENTS as E } from '@shared/socketEvents';
import type { GameState } from '@shared/types';
import { socket } from '../../socket';
import LobbyBuzzerTest from '../shared/LobbyBuzzerTest';
import LobbySpeakerTest from '../shared/LobbySpeakerTest';
import PlayerJoinCode from '../shared/PlayerJoinCode';
import LobbyRulesScript from './LobbyRulesScript';
import PlayersTab from './PlayersTab';
import ShareLink from './ShareLink';
import TeamsPanel from './TeamsPanel';

function getReadiness(state: GameState) {
  const blocker = getStartGameBlocker(state);
  switch (blocker?.kind) {
    case 'phase': return { message: 'The game is no longer in the lobby' };
    case 'players': return { message: 'Waiting for players to join', target: 'lobby-player-name' };
    case 'teams': return { message: 'Create a team', target: 'lobby-team-name' };
    case 'assignment': return { message: `Assign ${blocker.player.name} to a team`, target: `lobby-assignment-${blocker.player.id}` };
    case 'captain': {
      const team = blocker.team;
      const member = state.players.find(player => player.teamId === team.id);
      if (member) return { message: `Choose a captain for ${team.name}`, target: `lobby-captain-${team.id}` };
      return { message: `Assign a player to ${team.name}`, target: `lobby-assignment-${state.players[0].id}` };
    }
    default: return null;
  }
}

export default function HostLobby({
  gameState, roomCode, ready, boardUrl, buzzUrl, qrUrl, playersProps, onPractice, onPlayTheme,
}: {
  gameState: GameState;
  roomCode: string;
  ready: boolean;
  boardUrl: string;
  buzzUrl: string;
  qrUrl: string;
  playersProps: Omit<ComponentProps<typeof PlayersTab>, 'lobbyControls'>;
  onPractice: (action: 'open' | 'reset') => void;
  onPlayTheme: () => void;
}) {
  const [showTestBuzzers, setShowTestBuzzers] = useState(false);
  const [setupError, setSetupError] = useState('');
  const [modeError, setModeError] = useState('');
  const [startError, setStartError] = useState('');
  const [starting, setStarting] = useState(false);
  const blocker = getReadiness(gameState);

  function updateSetup(event: typeof E.HOST_SET_MODE | typeof E.HOST_ASSIGN_TEAM, payload: object) {
    if (!ready || !socket.connected) return;
    socket.emit(event, { roomCode, ...payload }, (result: { ok: boolean; error?: string }) => {
      const setError = event === E.HOST_SET_MODE ? setModeError : setSetupError;
      setError(result.ok ? '' : result.error ?? 'Could not update the lobby.');
    });
  }

  function start() {
    if (!ready || !socket.connected || blocker || starting) return;
    setStarting(true);
    setStartError('');
    socket.timeout(5000).emit(E.HOST_START, { roomCode }, (error: Error | null, result?: { ok: boolean; error?: string }) => {
      setStarting(false);
      if (error || !result?.ok) {
        setStartError(error ? 'Start was not confirmed. Check the game state and try again.' : result?.error ?? 'Could not start the game.');
      }
    });
  }

  function focusBlocker() {
    const control = blocker?.target && document.getElementById(blocker.target);
    if (!control) return;
    control.scrollIntoView?.({ block: 'center' });
    control.focus({ preventScroll: true });
  }

  return (
    <main className="host-lobby" aria-label="Lobby setup">
      <div className="host-lobby-sidebar">
        <section className="host-lobby-invite host-lobby-panel" aria-labelledby="lobby-invite-title">
          <h2 id="lobby-invite-title" className="text-lg font-bold">Invite players</h2>
          <p className="text-sm text-slate-300">Room code <strong className="ml-1 font-mono text-lg tracking-wider text-jeopardy-gold">{roomCode}</strong></p>
          <ShareLink label="Player buzzer link" url={buzzUrl} shareLabel="Share join link" />
          <a className="host-touch-link btn-ghost justify-center text-sm" href={boardUrl} target="_blank" rel="noopener noreferrer">Open Board View</a>
          <details className="host-disclosure">
            <summary>Show player QR</summary>
            <PlayerJoinCode roomCode={roomCode} baseUrl={gameState.settings.playerJoinBaseUrl} compact />
            <a className="host-touch-link mt-2 text-sm text-jeopardy-gold underline" href={qrUrl} target="_blank" rel="noopener noreferrer">Open projector QR</a>
          </details>
        </section>

        <section className="host-lobby-start host-lobby-panel" aria-label="Game readiness">
          <div className="flex items-center justify-between gap-2">
            <p id="lobby-readiness" role="status" className={`min-w-0 break-words text-sm ${ready && !blocker ? 'text-emerald-300' : 'text-slate-200'}`}>
              {ready ? blocker?.message ?? 'Ready to start' : 'Waiting for host connection'}
            </p>
            {ready && blocker?.target && <button type="button" className="shrink-0 rounded px-2 text-sm text-jeopardy-gold underline"
              aria-label={`Go to setup: ${blocker.message}`} onClick={focusBlocker}>Go to setup</button>}
          </div>
          <button type="button" className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-50"
            aria-describedby="lobby-readiness" disabled={!ready || !!blocker || starting} onClick={start}>
            {starting ? 'Starting…' : 'Start game'}
          </button>
          {startError && <p role="alert" className="text-sm text-red-300">{startError}</p>}
        </section>
      </div>

      <div className="host-lobby-setup">
        <section className="host-lobby-panel space-y-3" aria-labelledby="lobby-mode-title">
          <h2 id="lobby-mode-title" className="text-lg font-bold">Game mode</h2>
          <fieldset aria-labelledby="lobby-mode-title" disabled={!ready} className="grid min-w-0 grid-cols-2 gap-2">
            {[
              { value: 'teams', label: 'Teams', description: 'Players share a team score.' },
              { value: 'individual', label: 'Individual', description: 'Players keep their own scores.' },
            ].map(({ value, label, description }) => (
              <label key={value} className="block min-w-0">
                <input type="radio" name="lobby-game-mode" value={value} className="peer sr-only"
                  aria-label={label} aria-describedby={`lobby-mode-${value}-description`}
                  checked={(gameState.mode ?? 'teams') === value}
                  onChange={() => updateSetup(E.HOST_SET_MODE, { mode: value })} />
                <span className="flex h-full cursor-pointer flex-col gap-1 rounded-lg border border-slate-600 bg-slate-800 p-3 hover:border-slate-400 peer-checked:border-jeopardy-gold peer-checked:bg-jeopardy-gold/10 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-jeopardy-gold peer-disabled:cursor-default peer-disabled:opacity-60">
                  <span className="font-bold">{label}</span>
                  <span id={`lobby-mode-${value}-description`} className="text-sm text-slate-300">{description}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {modeError && <p role="alert" className="text-sm text-red-300">{modeError}</p>}
        </section>

        <fieldset disabled={!ready} className="host-lobby-panel min-w-0 space-y-3">
          <section aria-labelledby="lobby-roster-title" className="space-y-3">
            <h2 id="lobby-roster-title" className="text-lg font-bold">
              Players <span className="ml-1 text-sm font-normal text-slate-300">{gameState.players.length} joined</span>
            </h2>
            <PlayersTab {...playersProps} lobbyControls={{
              showTestBuzzers,
              onAssignTeam: (playerId, teamId) => updateSetup(E.HOST_ASSIGN_TEAM, { playerId, teamId }),
            }} />
            {setupError && <p role="alert" className="text-sm text-red-300">{setupError}</p>}
          </section>
          {gameState.mode === 'teams' && <section aria-labelledby="lobby-teams-title" className="space-y-3 border-t border-slate-700 pt-3">
            <h2 id="lobby-teams-title" className="text-lg font-bold">Teams</h2>
            <TeamsPanel gameState={gameState} roomCode={roomCode} />
          </section>}
        </fieldset>

        <details className="host-disclosure host-lobby-tools bg-gray-900">
          <summary className="font-bold">Host tools</summary>
          <div className="space-y-3">
            <fieldset disabled={!ready} className="min-w-0 space-y-3">
              <button type="button" className="btn-ghost text-sm" onClick={onPlayTheme}>Play theme</button>
              <LobbySpeakerTest roomCode={roomCode} />
              <LobbyBuzzerTest gameState={gameState} onAction={onPractice}>
                <label className="flex min-h-11 items-center gap-2 text-sm text-slate-200">
                  <input type="checkbox" checked={showTestBuzzers} onChange={event => setShowTestBuzzers(event.target.checked)} />
                  Show test buzzers in the roster
                </label>
              </LobbyBuzzerTest>
            </fieldset>
          </div>
        </details>
        <LobbyRulesScript initiallyOpen={false} compact />
      </div>
    </main>
  );
}
