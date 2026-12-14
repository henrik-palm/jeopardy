import type { FinalPublicState } from '../../types.js';
import { sessions, resetSelectedQuestion } from './state.js';

// Get/set the public Final Jeopardy sub-state on a session (used by finalJeopardy.ts).
export function getFinalState(roomCode: string): FinalPublicState | null | undefined {
  const session = sessions.get(roomCode);
  return session?.finalJeopardy;
}

export function setFinalState(roomCode: string, fj: FinalPublicState | null): boolean {
  const session = sessions.get(roomCode);
  if (!session) return false;
  session.finalJeopardy = fj;
  return true;
}

export function setLastCorrectPlayer(roomCode: string, playerId: string): boolean {
  const session = sessions.get(roomCode);
  if (!session) return false;
  session.lastCorrectPlayerId = playerId;
  return true;
}

// Advances to the next round. An unrevealed preview can be discarded.
// Rejects if a clue has been shown, a DD/FJ has started, or this
// is already the last round. Players, scores, stats and lastCorrectPlayerId
// all carry over — only the per-question/buzzer/lockout state resets.
export function advanceRound(roomCode: string, roundCount: number): { ok: boolean; error?: string } {
  const session = sessions.get(roomCode);
  if (!session) return { ok: false, error: 'Room not found' };
  if (session.phase !== 'playing') return { ok: false, error: 'Start the game before advancing rounds' };
  if (session.clueVisible || session.dailyDouble) return { ok: false, error: 'A question is still active' };
  if (session.finalJeopardy) return { ok: false, error: 'Final Jeopardy is in progress' };
  if (session.currentRoundIndex >= roundCount - 1) return { ok: false, error: 'Already on the last round' };

  session.currentRoundIndex += 1;
  resetSelectedQuestion(session);
  return { ok: true };
}
