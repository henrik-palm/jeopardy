import { hasPendingAnswer } from '@shared/questionFlow';
import type { GameState } from '@shared/types';

export function ignoresHostShortcut(target: EventTarget | null): boolean {
  if (!target || !('closest' in target)) return false;
  const element = target as Element;
  return !!element.closest('input, textarea, select, [contenteditable="true"], summary, a')
    || (!!element.closest('button') && !element.closest('.host-clue-dock'));
}

// Called only for an active regular question, after excluding typing and repeats.
export function getQuestionShortcut(
  event: Pick<KeyboardEvent, 'code' | 'key'>,
  state: Pick<GameState, 'clueVisible' | 'responseVisible' | 'buzzerState' | 'buzzedPlayerId' | 'buzzHistory'> & Partial<Pick<GameState, 'buzzWindow'>>,
): 'reveal' | 'open' | 'response' | 'close' | 'wrong' | 'correct' | null {
  if (event.code === 'Space' || event.key === ' ') {
    if (state.responseVisible) return hasPendingAnswer(state) ? null : 'close';
    if (!state.clueVisible) return 'reveal';
    if (state.buzzerState === 'idle') return 'open';
  } else if (event.key.toLowerCase() === 'r' && state.clueVisible && !state.responseVisible && !hasPendingAnswer(state) && !state.buzzWindow) {
    return 'response';
  } else if (event.key.toLowerCase() === 'y' && state.buzzerState === 'locked' && hasPendingAnswer(state)) {
    return 'correct';
  } else if (event.key.toLowerCase() === 'n' && state.buzzerState === 'locked' && hasPendingAnswer(state)) {
    return 'wrong';
  }
  return null;
}
