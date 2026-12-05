import { hasPendingAnswer } from './questionFlow.js';
import type { GameState } from './types.js';

/** The state a host was looking at when requesting a live action. */
export function hostStage(state: GameState): string {
  const final = state.finalJeopardy;
  const dailyDouble = state.dailyDouble;
  return JSON.stringify([
    state.phase, state.currentRoundIndex, state.activeQuestionId, state.clueVisible, state.responseVisible,
    state.buzzerState, state.buzzedPlayerId, state.buzzTimestamp, hasPendingAnswer(state),
    state.clueRecordingId ?? null, state.dailyDoubleRevealed,
    dailyDouble?.stage, dailyDouble?.playerId, dailyDouble?.wager, dailyDouble?.outcome, dailyDouble?.timer?.startedAt,
    final?.stage, final?.revealIndex, final?.revealStep, final?.contestants[final.revealIndex]?.playerId,
    final?.currentReveal?.wager, final?.currentReveal?.answer,
  ]);
}

export type HostCommand = (event: string, payload?: object, onSuccess?: () => void) => void;
