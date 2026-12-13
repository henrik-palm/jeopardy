import { useMobileHost } from '../../hooks/useMobileHost';
import HostClueLayout from './HostClueLayout';
import { useEffect, useRef, type ReactNode } from 'react';
import { hasPendingAnswer } from '@shared/questionFlow';
import ResponseMedia from '../shared/ResponseMedia';
import BuzzResults from '../shared/BuzzResults';
import type { BuzzEntry, Player, Question } from '@shared/types';
import { PERMANENT_LOCKOUT } from '@shared/types';

export default function ActiveQuestionPanel({
  activeQ,
  clueVisible,
  readingClue = false,
  playingClip = false,
  onRevealClue,
  responseVisible,
  buzzerState,
  buzzWinner,
  buzzWinnerId,
  players,
  buzzLockouts,
  buzzHistory,
  collectingBuzzes = false,
  buzzedPlayerId,
  onShowAnswer,
  onEnableBuzzer,
  onLockBuzzer,
  onResetBuzzer,
  onAward,
  onMarkWrong,
  onClose,
  onCancel,
  category,
  statusContent,
  mediaControls,
}: {
  category?: string;
  statusContent?: ReactNode;
  mediaControls?: ReactNode;
  activeQ: Question;
  clueVisible: boolean;
  readingClue?: boolean;
  playingClip?: boolean;
  onRevealClue: () => void;
  responseVisible: boolean;
  buzzerState: 'idle' | 'open' | 'locked';
  buzzWinner: string | null;
  buzzWinnerId: string | null;
  players: Player[];
  buzzLockouts: Record<string, number>;
  buzzHistory: BuzzEntry[];
  collectingBuzzes?: boolean;
  buzzedPlayerId: string | null;
  onShowAnswer: () => void;
  onEnableBuzzer: () => void;
  onLockBuzzer: () => void;
  onResetBuzzer: () => void;
  onAward: (playerId: string, correct: boolean) => void;
  onMarkWrong: (playerId: string) => void;
  onClose: () => void;
  onCancel?: () => void;
}) {
  const mobile = useMobileHost();
  const actionsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Clicking a card does not move focus out of form fields in every browser.
    // Give the newly selected question a predictable keyboard starting point.
    if (!mobile) actionsRef.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }, [activeQ.id, mobile]);

  const pendingAnswer = hasPendingAnswer({ buzzedPlayerId, buzzHistory });
  const lockedOut = players.filter(p => buzzLockouts[p.id] === PERMANENT_LOCKOUT);

  const judged = !!buzzedPlayerId && !pendingAnswer;
  const stage = !clueVisible ? 0 : responseVisible ? 4 : pendingAnswer ? 2 : judged ? 3 : 1;
  const title = !clueVisible ? 'Card selected' : pendingAnswer ? `${buzzWinner ?? 'Player'} is answering`
    : responseVisible ? 'Answer on board' : judged ? 'Answer accepted'
    : readingClue ? 'Reading clue recording' : playingClip ? 'Playing clip — buzzers locked' : collectingBuzzes ? 'Receiving buzzes' : buzzerState === 'open' ? 'Waiting for a buzz' : 'Clue on board';
  const hint = !clueVisible ? 'Preview the clue and expected answer before showing it on the board.' : pendingAnswer ? 'Accept the answer, or reject it to reopen buzzers.'
    : responseVisible ? 'Close the question to return to the board.' : judged ? 'Show the answer, then close the question.'
    : readingClue ? 'Buzzers will open automatically when the recording finishes. If autoplay is blocked, press Play on the board.'
    : playingClip ? 'Buzzers open when the audio ends. If playback is blocked, press Play on the board or use the host playback controls.'
    : buzzerState === 'open' ? 'If nobody answers, show the answer to continue.' : 'Open buzzers when players can answer.';
  const primary = 'w-full min-h-12 rounded-lg bg-jeopardy-gold px-4 py-3 font-bold text-jeopardy-dark hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed';
  const returnToBoard = onCancel && (
    <button type="button" className="btn-ghost min-h-12 text-sm" onClick={onCancel}>Return to board</button>
  );

  return (
    <HostClueLayout keepInView={activeQ.id + ':' + stage} actions={
      <div ref={actionsRef} className="host-clue-dock space-y-2">
        <h2 className="text-xs font-bold uppercase tracking-wider text-gray-400">Question actions</h2>
        {!clueVisible ? (
          <button className={primary} onClick={onRevealClue}>{activeQ.isDailyDouble ? 'Activate Daily Double' : mobile ? 'Show clue on board' : 'Show Clue'}<span className="host-desktop-shortcut"> (Space)</span></button>
        ) : pendingAnswer ? (
          <div>
            <div className="flex gap-2">
              <button className="host-ruling bg-green-800 hover:bg-green-700" disabled={!buzzWinnerId}
                onClick={() => { if (buzzWinnerId) onAward(buzzWinnerId, true); }}>{mobile ? <>Correct · +{activeQ.value}</> : '✓ Accept (Y)'}</button>
              <button className="host-ruling bg-red-800 hover:bg-red-700" disabled={!buzzWinnerId}
                onClick={() => { if (buzzWinnerId) onMarkWrong(buzzWinnerId); }}>{mobile ? <>Incorrect · −{activeQ.value}</> : '✗ Reject (N)'}</button>
            </div>
            {mobile && <p className="mt-1 text-center text-xs text-slate-300">Incorrect reopens buzzers</p>}
          </div>
        ) : responseVisible ? (
          <div className={onCancel ? 'grid grid-cols-2 gap-2' : undefined}>
            <button className={primary} onClick={onClose}>Close Question<span className="host-desktop-shortcut"> (Space)</span></button>
            {returnToBoard}
          </div>
        ) : buzzerState === 'idle' && !judged ? (
          <>
            <button className={primary} onClick={onEnableBuzzer}>{readingClue ? 'Skip Recording & Open Buzzers' : playingClip ? 'Skip Audio & Open Buzzers' : 'Open Buzzers'}<span className="host-desktop-shortcut"> (Space)</span></button>
            <button className="btn-ghost text-sm w-full" onClick={onShowAnswer}>Show Answer on Board<span className="host-desktop-shortcut"> (R)</span></button>
          </>
        ) : (
          <button className={primary} disabled={collectingBuzzes && !judged} onClick={onShowAnswer}>Show Answer on Board<span className="host-desktop-shortcut"> (R)</span></button>
        )}
      </div>}>

      <section aria-label="Question status" className="rounded-xl border border-gray-700 bg-gray-950/50 p-4 space-y-3">
        <div role="status">
          <div className="text-xs uppercase tracking-wider text-gray-400 mb-1">Question status</div>
          <div className="font-bold text-lg text-jeopardy-gold">{title}</div>
          <p className="host-status-hint text-sm text-gray-300 mt-1">{hint}</p>
        </div>
        <ol aria-label="Question progress" className="host-desktop-shortcut flex gap-1">
          {['Selected', 'Clue / buzzers', 'Judge', 'Answer', 'Close'].map((label, index) => (
            <li key={label} aria-current={index === stage ? 'step' : undefined}
              className={`flex-1 border-t-2 pt-2 text-[10px] ${index <= stage ? 'border-jeopardy-gold text-jeopardy-gold' : 'border-gray-700 text-gray-500'}`}>{label}</li>
          ))}
        </ol>
        <div className={pendingAnswer ? 'host-judging-status' : undefined}>{statusContent}</div>
      </section>

      <section aria-label="Question information" className={`host-question-info space-y-3 ${pendingAnswer ? 'host-judging' : ''}`}>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-xs font-bold uppercase tracking-wider text-gray-400">{category || 'Question information'}</h2>
          <span className="text-jeopardy-gold font-black text-xl">{activeQ.value}</span>
        </div>
        <div className="host-clue-copy bg-gray-800 rounded-lg p-4 text-lg text-white leading-relaxed break-words">
          <div className="text-xs text-gray-400 uppercase mb-2">Clue</div>
          {activeQ.clue}
        {activeQ.mediaType === 'image' && activeQ.mediaUrl && <img src={activeQ.mediaUrl} alt="Clue image"
          className="mt-3 max-h-80 w-full rounded-lg object-contain" />}
        </div>
        <div className={`host-expected-answer border rounded-lg p-4 text-lg leading-relaxed break-words transition-colors ${responseVisible
          ? 'bg-jeopardy-gold/10 border-jeopardy-gold text-white'
          : 'bg-gray-800 border-gray-700 text-gray-300'}`}>
          <div className={`text-xs uppercase mb-2 ${responseVisible ? 'text-jeopardy-gold' : 'text-gray-400'}`}>Answer · {responseVisible ? 'Shown on board' : 'Host only'}</div>
          <div className="whitespace-pre-line">{activeQ.response}</div>
          <ResponseMedia {...activeQ} staticOnly />
        </div>
      </section>
      {(lockedOut.length > 0 || (!collectingBuzzes && buzzHistory.length > 0)) && <details className="host-disclosure"><summary>Buzz order and lockouts</summary>
        {lockedOut.length > 0 && (
          <div className="mt-2">
            <div className="text-[10px] text-gray-500 uppercase mb-1">Ineligible this question</div>
            <div className="flex flex-wrap gap-1">
              {lockedOut.map(p => (
                <span key={p.id} className="text-xs bg-red-900 text-red-300 px-2 py-0.5 rounded-full">
                  {p.name}
                </span>
              ))}
            </div>
          </div>
        )}

        {!collectingBuzzes && <BuzzResults entries={buzzHistory} winnerId={buzzedPlayerId} />}

      </details>}
        {mediaControls}
        {(!responseVisible || pendingAnswer) && <details className="host-disclosure text-sm text-slate-300">
          <summary>More controls</summary>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {clueVisible && !responseVisible && <>
              {buzzerState === 'open' && <button className="btn-ghost text-sm" onClick={onLockBuzzer}>Lock Buzzers</button>}
              <button className="btn-ghost text-sm" aria-label="Reset Buzzers"
                title="Cancel the current buzz and clear the buzz results without changing scores, then reopen buzzers."
                onClick={onResetBuzzer}>Reset Buzzers</button>
            </>}
            {!responseVisible && <div className={onCancel ? 'col-span-2 grid grid-cols-2 gap-2' : undefined}>
              <button className="btn-danger w-full text-sm disabled:opacity-40 disabled:cursor-not-allowed"
                disabled={pendingAnswer} onClick={onClose}>Close Question</button>
              {returnToBoard}
            </div>}
          </div>
          {pendingAnswer && <p className="mt-2 text-xs text-yellow-300">Judge the current answer or reset buzzers before closing.</p>}
        </details>}
    </HostClueLayout>
  );
}
