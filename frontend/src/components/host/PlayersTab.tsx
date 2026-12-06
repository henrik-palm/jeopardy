import { useEffect, useState } from 'react';
import TestBuzzerButton from './TestBuzzerButton';
import type { GameState, Player } from '@shared/types';
import { LIMITS } from '@shared/limits';
import { formatScore } from '../../utils/format';

type AddPlayerProps = {
  addPlayerName: string;
  onAddPlayerNameChange: (value: string) => void;
  onAddPlayer: () => void;
};

export function AddPlayerControl({ id, addPlayerName, onAddPlayerNameChange, onAddPlayer }: AddPlayerProps & { id?: string }) {
  return (
    <div className="flex gap-2">
      <input id={id} aria-label="Player name" className="input-field min-w-0 flex-1"
        placeholder="Player name..." value={addPlayerName}
        onChange={event => onAddPlayerNameChange(event.target.value)}
        onKeyDown={event => event.key === 'Enter' && onAddPlayer()} />
      <button type="button" className="btn-primary text-sm py-1 px-3" aria-label="Add player" onClick={onAddPlayer}>Add</button>
    </div>
  );
}

export default function PlayersTab({
  players,
  gameState,
  roomCode,
  teamMode = false,
  membershipLocked = false,
  lobbyControls,
  addPlayerName,
  onAddPlayerNameChange,
  onAddPlayer,
  renamingPlayerId,
  renameValue,
  onRenameValueChange,
  renameError,
  onStartRename,
  onCancelRename,
  onSaveRename,
  onAdjustScore,
  onRemovePlayer,
}: {
  players: Player[];
  gameState?: GameState;
  roomCode?: string;
  teamMode?: boolean;
  membershipLocked?: boolean;
  lobbyControls?: {
    showTestBuzzers: boolean;
    onAssignTeam: (playerId: string, teamId: string | null) => void;
  };
  renamingPlayerId: string | null;
  renameValue: string;
  onRenameValueChange: (v: string) => void;
  renameError: string;
  onStartRename: (player: { id: string; name: string }) => void;
  onCancelRename: () => void;
  onSaveRename: (playerId: string) => void;
  onAdjustScore: (playerId: string, delta: number) => void;
  onRemovePlayer: (playerId: string) => void;
} & AddPlayerProps) {
  const [showLiveTestBuzzers, setShowLiveTestBuzzers] = useState(false);
  const showTestBuzzers = lobbyControls?.showTestBuzzers ?? showLiveTestBuzzers;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!showTestBuzzers) return;
    const timer = window.setInterval(() => tick(value => value + 1), 100);
    return () => window.clearInterval(timer);
  }, [showTestBuzzers]);
  const now = Date.now();
  const lobbyTeams = lobbyControls && teamMode ? gameState?.teams : undefined;
  return (
    <div className="space-y-3">
      {!lobbyControls && !membershipLocked && <AddPlayerControl addPlayerName={addPlayerName}
        onAddPlayerNameChange={onAddPlayerNameChange} onAddPlayer={onAddPlayer} />}
      {!lobbyControls && gameState && roomCode && <div className="space-y-1">
        <label className="flex items-center gap-2 text-sm text-gray-300">
          <input type="checkbox" checked={showTestBuzzers} onChange={e => setShowLiveTestBuzzers(e.target.checked)} />
          Show test buzzers
        </label>
        {showTestBuzzers && <p className="text-xs text-gray-400">{gameState.phase === 'lobby' ? 'Simulate phone presses for the lobby buzzer test.' : 'Simulate player buzzes here. Results affect normal game stats and scoring.'}</p>}
      </div>}
      {players.length === 0 && (
        <p className="text-sm text-slate-300">{lobbyControls
          ? 'Share the join link or add a player in Host tools.'
          : 'No players. Add some above or share the buzzer URL.'}</p>
      )}
      {players.map(player => {
        const team = lobbyTeams?.find(team => team.id === player.teamId);
        const captain = team?.captainPlayerId === player.id;
        return (
          <div key={player.id} className={lobbyControls ? 'host-lobby-player' : 'bg-gray-800 rounded-lg p-3 flex flex-col gap-2'}>
            <div className={lobbyControls ? 'flex flex-wrap items-center gap-x-3 gap-y-1' : ''}>
              <div className={lobbyControls ? 'flex min-w-36 flex-1 items-center gap-2' : 'flex items-center gap-2'}>
                <div className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: team?.color ?? player.color }} />
                <div className="flex-1 min-w-0">
                  {renamingPlayerId === player.id ? (
                    <div className="flex flex-col gap-1">
                      <div className="flex gap-1">
                        <input
                          autoFocus
                          aria-label={`Name for ${player.name}`} className="input-field min-w-0 flex-1 py-1"
                          value={renameValue}
                          onChange={e => onRenameValueChange(e.target.value)}
                          onKeyDown={e => { if (e.key === 'Enter') onSaveRename(player.id); if (e.key === 'Escape') onCancelRename(); }}
                          maxLength={LIMITS.PLAYER_NAME_MAX}
                        />
                        <button className="text-xs bg-jeopardy-gold text-jeopardy-dark font-bold px-2 py-1 rounded" onClick={() => onSaveRename(player.id)}>Save</button>
                        <button className="text-xs bg-gray-700 hover:bg-gray-600 px-2 py-1 rounded" aria-label="Cancel rename" onClick={onCancelRename}>✕</button>
                      </div>
                      {renameError && <p className="text-red-400 text-xs">{renameError}</p>}
                    </div>
                  ) : (
                    <div className="flex items-center gap-1">
                      <span className={`font-bold text-sm ${lobbyControls ? 'min-w-0 break-words' : 'truncate'}`}>{player.name}</span>
                      <button
                        className="text-gray-500 hover:text-gray-300 text-xs flex-shrink-0"
                        aria-label={`Rename ${player.name}`}
                        onClick={() => onStartRename(player)}
                      >✎</button>
                    </div>
                  )}
                  {captain && <p className="text-xs text-slate-300">Captain</p>}
                  {!teamMode && gameState?.phase !== 'lobby' && <div className="font-black" style={{ color: player.score < 0 ? '#ef4444' : '#FFD700' }}>
                    {formatScore(player.score)}
                  </div>}
                </div>
                <div className="flex gap-1 flex-shrink-0">
                  {!teamMode && gameState?.phase !== 'lobby' && <button className="text-xs bg-gray-700 hover:bg-gray-600 px-2 py-1 rounded" onClick={() => onAdjustScore(player.id, 100)}>+100</button>}
                  {!teamMode && gameState?.phase !== 'lobby' && <button className="text-xs bg-gray-700 hover:bg-gray-600 px-2 py-1 rounded" onClick={() => onAdjustScore(player.id, -100)}>-100</button>}
                  {!membershipLocked && <button className="text-xs text-red-400 hover:text-red-200 px-2" aria-label={`Remove ${player.name}`} onClick={() => onRemovePlayer(player.id)}>✕</button>}
                </div>
              </div>
              {lobbyTeams && <select id={`lobby-assignment-${player.id}`} aria-label={`Team for ${player.name}`}
                className="input-field w-auto max-w-full text-sm" disabled={!lobbyTeams.length} value={team?.id ?? ''}
                onChange={event => lobbyControls?.onAssignTeam(player.id, event.target.value || null)}>
                <option value="">Unassigned</option>
                {lobbyTeams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
              </select>}
            </div>
            {showTestBuzzers && gameState && roomCode && <TestBuzzerButton
              gameState={gameState} player={player} roomCode={roomCode} now={now} />}
          </div>
        );
      })}
    </div>
  );
}
