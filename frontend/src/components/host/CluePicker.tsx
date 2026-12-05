import { useState } from 'react';
import type { Round, Question } from '@shared/types';

export default function CluePicker({ round, answered, onOpenQuestion, activeQuestionId, disabled }: {
  round: Round;
  answered: Set<string>;
  onOpenQuestion: (question: Question) => void;
  activeQuestionId: string | null;
  disabled: boolean;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  return <section aria-label="Choose a clue" className="host-clue-picker space-y-2 lg:hidden">
    <h2 className="text-xl font-bold text-white">Choose a clue</h2>
    {round.categories.map((category, index) => {
      const name = category.name || `Category ${index + 1}`;
      const remaining = category.questions.filter(question => !answered.has(question.id)).length;
      const open = expanded === category.id;
      const id = `host-clues-${index}`;
      const questions = [...category.questions].sort((a, b) => a.value - b.value);
      return <div key={category.id} className="rounded-lg border border-slate-700 bg-slate-900">
        <button type="button" className="flex min-h-14 w-full items-center justify-between gap-3 px-3 py-2 text-left"
          aria-expanded={open} aria-controls={id} data-category-id={category.id}
          onClick={() => setExpanded(open ? null : category.id)}>
          <span className="min-w-0 break-words font-bold">{name}</span>
          <span className="shrink-0 text-sm text-slate-300">{remaining} left <span aria-hidden="true">{open ? '−' : '+'}</span></span>
        </button>
        <div id={id} hidden={!open} className="pb-3 px-3">
          {questions.length ? <div className="grid grid-cols-3 gap-2">
            {questions.map(question => {
              const played = answered.has(question.id);
              const selected = question.id === activeQuestionId;
              return <button key={question.id} type="button" disabled={played || disabled}
                aria-label={`${name}, ${question.value} points${played ? ', played' : ''}${question.isDailyDouble && !played ? ', Daily Double' : ''}`}
                aria-current={selected ? 'true' : undefined}
                onClick={() => onOpenQuestion(question)}
                className="host-clue-value rounded-lg px-1 py-2 font-bold">
                {question.value}
                {played && <span className="block text-xs font-normal">Played</span>}
                {question.isDailyDouble && !played && <span className="block text-xs">DD</span>}
              </button>;
            })}
          </div> : <p className="text-sm text-slate-300">No clues in this category.</p>}
        </div>
      </div>;
    })}
    {round.categories.length === 0 && <p className="text-slate-300">This round has no categories.</p>}
  </section>;
}
