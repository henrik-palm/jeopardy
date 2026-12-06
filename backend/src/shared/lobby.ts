import type { GameState, Player, Team } from './types.js';

type LobbyState = Pick<GameState, 'phase' | 'mode' | 'players' | 'teams'>;
type StartGameBlocker =
  | { kind: 'phase' | 'players' | 'teams' }
  | { kind: 'assignment'; player: Player }
  | { kind: 'captain'; team: Team };

export function getStartGameBlocker(state: LobbyState): StartGameBlocker | null {
  if (state.phase !== 'lobby') return { kind: 'phase' };
  if (!state.players.length) return { kind: 'players' };
  if (state.mode === 'teams') {
    if (!state.teams.length) return { kind: 'teams' };
    const unassigned = state.players.find(player => !state.teams.some(team => team.id === player.teamId));
    if (unassigned) return { kind: 'assignment', player: unassigned };
    const withoutCaptain = state.teams.find(team => !state.players.some(player => player.teamId === team.id && player.id === team.captainPlayerId));
    if (withoutCaptain) return { kind: 'captain', team: withoutCaptain };
  }
  return null;
}

export function getStartGameError(state: LobbyState): string | null {
  switch (getStartGameBlocker(state)?.kind) {
    case 'phase': return 'The game is no longer in the lobby';
    case 'players': return 'Add at least one player before starting';
    case 'teams': return 'Create a team before starting';
    case 'assignment': return 'Assign every player to a team before starting';
    case 'captain': return 'Choose a captain for each team before starting';
    default: return null;
  }
}
