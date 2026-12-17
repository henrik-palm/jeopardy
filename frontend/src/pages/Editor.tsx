import { newId } from '../utils/id';
import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import type { EditableBoard, Category, Question, FinalJeopardyBoard, Round } from '@shared/types';
import FinalJeopardyEditor from '../components/final/FinalJeopardyEditor';
import { hostFetch } from '../lib/hostAuth';
import MediaEditor from '../components/shared/MediaEditor';

const API = '/api';

function newQuestion(value: number): Question {
  return { id: newId(), value, clue: '', response: '' };
}
function newCategory(pointValues: number[]): Category {
  return { id: newId(), name: '', questions: pointValues.map(newQuestion) };
}
function newRound(categoryCount: number, pointValues: number[], name?: string): Round {
  return {
    id: newId(),
    name,
    categories: Array.from({ length: categoryCount }, () => newCategory(pointValues)),
    pointValues,
  };
}
export default function Editor() {
  const { boardId } = useParams<{ boardId: string }>();
  const navigate = useNavigate();
  const [loadError, setLoadError] = useState('');
  const [board, setBoard] = useState<EditableBoard | null>(null);
  const [roundIdx, setRoundIdx] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const boardActions = useRef<HTMLDetailsElement>(null);
  const boardActionsTrigger = useRef<HTMLElement>(null);
  const accessDialog = useRef<HTMLDialogElement>(null);
  const [draftShared, setDraftShared] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [sharingError, setSharingError] = useState('');
  const [sharingNotice, setSharingNotice] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [editingQuestion, setEditingQuestion] = useState<{ catIdx: number; qIdx: number } | null>(null);
  const [editingFinal, setEditingFinal] = useState(false);

  useEffect(() => {
    hostFetch(`${API}/boards/${boardId}`)
      .then(r => { if (!r.ok) throw new Error('Board unavailable'); return r.json(); })
      .then(setBoard).catch(error => setLoadError(error.message));
  }, [boardId]);

  useEffect(() => {
    if (!sharingNotice) return;
    const timer = window.setTimeout(() => setSharingNotice(''), 4000);
    return () => window.clearTimeout(timer);
  }, [sharingNotice]);

  async function save(b: EditableBoard) {
    if (saving || deleting) return;
    setSaving(true);
    setSaved(false);
    setSaveError('');
    try {
      const headers = new Headers({ 'Content-Type': 'application/json' });
      if (b.updatedAt) headers.set('X-Board-Version', b.updatedAt);
      const res = await hostFetch(`${API}/boards/${b.id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ name: b.name, rounds: b.rounds, finalJeopardy: b.finalJeopardy ?? null }),
      });
      if (res.status === 409) throw new Error('Someone saved a newer version. Copy any unsaved changes before reopening the board.');
      if (res.status === 404) throw new Error('This board is no longer available to you. Your edits are still open here.');
      if (!res.ok) throw new Error('Could not save the board. Please try again.');
      const updated: EditableBoard = await res.json();
      setBoard(current => current?.id === b.id ? { ...current, updatedAt: updated.updatedAt } : current);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (error) {
      setSaveError((error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (!board) return <div className="flex items-center justify-center h-screen text-gray-400">{loadError || 'Loading...'}</div>;

  const round = board.rounds[roundIdx] ?? board.rounds[0];

  const shared = board.shared === true;

  function openAccessDialog() {
    setDraftShared(shared);
    setSharingError('');
    setSharingNotice('');
    boardActions.current?.removeAttribute('open');
    accessDialog.current?.showModal();
  }

  async function saveAccess() {
    if (!board?.canShare || sharing || deleting || draftShared === shared) return;
    setSharing(true);
    setSharingError('');
    try {
      const res = await hostFetch(`${API}/boards/${board.id}/sharing`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shared: draftShared }),
      });
      if (!res.ok) throw new Error('Could not change board sharing. Please try again.');
      const updated: { shared: boolean } = await res.json();
      setBoard(current => current?.id === board.id ? { ...current, shared: updated.shared } : current);
      accessDialog.current?.close();
      setSharingNotice(updated.shared ? 'Board shared with hosts' : 'Board is now private');
    } catch (error) {
      setSharingError((error as Error).message);
    } finally {
      setSharing(false);
    }
  }

  function updateRound(fn: (r: Round) => Round) {
    const rounds = [...board!.rounds];
    rounds[roundIdx] = fn(rounds[roundIdx]);
    setBoard({ ...board!, rounds });
  }

  function addCategory() {
    updateRound(r => ({ ...r, categories: [...r.categories, newCategory(r.pointValues)] }));
  }

  function removeCategory(idx: number) {
    if (!confirm('Remove this category?')) return;
    updateRound(r => ({ ...r, categories: r.categories.filter((_, i) => i !== idx) }));
  }

  function updateCategoryName(idx: number, name: string) {
    updateRound(r => {
      const cats = [...r.categories];
      cats[idx] = { ...cats[idx], name };
      return { ...r, categories: cats };
    });
  }

  function updateQuestion(catIdx: number, qIdx: number, updates: Partial<Question>) {
    updateRound(r => {
      const cats = [...r.categories];
      const qs = [...cats[catIdx].questions];
      qs[qIdx] = { ...qs[qIdx], ...updates };
      cats[catIdx] = { ...cats[catIdx], questions: qs };
      return { ...r, categories: cats };
    });
  }

  function updatePointValue(i: number, value: number) {
    updateRound(r => {
      const pv = [...r.pointValues];
      pv[i] = value;
      const cats = r.categories.map(cat => ({
        ...cat,
        questions: cat.questions.map((q, qi) => qi === i ? { ...q, value } : q),
      }));
      return { ...r, pointValues: pv, categories: cats };
    });
  }

  function addRow() {
    updateRound(r => {
      const newVal = (r.pointValues[r.pointValues.length - 1] ?? 0) + 200;
      const pv = [...r.pointValues, newVal];
      const cats = r.categories.map(cat => ({ ...cat, questions: [...cat.questions, newQuestion(newVal)] }));
      return { ...r, pointValues: pv, categories: cats };
    });
  }

  function renameRound(name: string) {
    updateRound(r => ({ ...r, name }));
  }

  function addRound() {
    const prev = board!.rounds[board!.rounds.length - 1];
    const pointValues = prev.pointValues.map(v => v * 2);
    const name = board!.rounds.length === 1 ? 'Double Jeopardy!' : undefined;
    const rounds = [...board!.rounds, newRound(prev.categories.length, pointValues, name)];
    setBoard({ ...board!, rounds });
    setRoundIdx(rounds.length - 1);
  }

  function moveRound(dir: -1 | 1) {
    const target = roundIdx + dir;
    if (target < 0 || target >= board!.rounds.length) return;
    const rounds = [...board!.rounds];
    [rounds[roundIdx], rounds[target]] = [rounds[target], rounds[roundIdx]];
    setBoard({ ...board!, rounds });
    setRoundIdx(target);
  }

  function removeRound() {
    if (board!.rounds.length <= 1) return;
    if (!confirm('Remove this round? This cannot be undone.')) return;
    const rounds = board!.rounds.filter((_, i) => i !== roundIdx);
    setBoard({ ...board!, rounds });
    setRoundIdx(Math.max(0, roundIdx - 1));
  }

  function saveFinalJeopardy(fj: FinalJeopardyBoard) {
    const b = { ...board!, finalJeopardy: fj };
    setBoard(b);
    save(b);
  }

  function removeFinalJeopardy() {
    const b = { ...board!, finalJeopardy: undefined };
    setBoard(b);
    save(b);
  }

  async function exportBoard() {
    if (!board || saving || deleting || exporting) return;
    setExportError('');
    setExporting(true);
    try {
      const res = await hostFetch(`${API}/boards/${board.id}/backup`);
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(typeof data?.error === 'string' ? data.error : 'Could not export the board.');
      }

      const disposition = res.headers.get('Content-Disposition') ?? '';
      const encodedName = /; filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
      const filename = encodedName
        ? decodeURIComponent(encodedName)
        : /; filename="([^"]+)"/i.exec(disposition)?.[1] ?? 'Board.zip';
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Could not export the board.');
    } finally {
      setExporting(false);
    }
  }

  async function deleteBoard() {
    if (!board || saving || sharing || deleting) return;
    if (!window.confirm(`Delete "${board.name}"? This will permanently delete the entire board and cannot be undone.`)) return;

    setDeleting(true);
    setDeleteError('');
    try {
      const res = await hostFetch(`${API}/boards/${board.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error('Delete failed');
      navigate('/');
    } catch {
      setDeleteError('Could not delete the board. Please try again.');
    } finally {
      setDeleting(false);
    }
  }

  const activeQ = editingQuestion != null
    ? round.categories[editingQuestion.catIdx]?.questions[editingQuestion.qIdx]
    : null;

  return (
    <div className="min-h-screen bg-jeopardy-dark flex flex-col">
      {/* Top bar */}
      <div className="bg-gray-900 border-b border-gray-700 px-4 py-3 flex flex-wrap items-center gap-4">
        <button onClick={() => navigate('/')} className="text-gray-400 hover:text-white">← Back</button>
        <div className="flex min-w-0 flex-1 basis-44 items-start gap-2 sm:max-w-sm">
          <div className="min-w-0 flex-1">
            <input
              aria-label="Board name"
              className="input-field text-lg font-bold"
              value={board.name}
              onChange={e => setBoard({ ...board, name: e.target.value })}
              placeholder="Board name"
            />
            {(board.canShare || shared) && (
              <p className="mt-1 text-sm text-gray-300">{shared ? 'Shared with hosts' : 'Private'}</p>
            )}
          </div>
          {board.canShare && (
            <details
              ref={boardActions}
              className="relative shrink-0"
              onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
              }}
              onKeyDown={event => {
                if (event.key !== 'Escape' || !event.currentTarget.open) return;
                event.currentTarget.open = false;
                boardActionsTrigger.current?.focus();
              }}
            >
              <summary
                ref={boardActionsTrigger}
                aria-label="Board actions"
                className="grid h-11 w-11 cursor-pointer list-none place-items-center rounded border border-gray-600 text-xl text-gray-200 hover:bg-gray-800 [&::-webkit-details-marker]:hidden"
              >
                <span aria-hidden="true">⋯</span>
              </summary>
              <div className="absolute right-0 z-10 mt-1 w-44 rounded-lg border border-gray-600 bg-gray-900 p-1 shadow-xl">
                <button
                  type="button"
                  aria-haspopup="dialog"
                  className="min-h-11 w-full rounded px-3 text-left text-sm text-white hover:bg-gray-800 disabled:opacity-50"
                  disabled={deleting}
                  onClick={openAccessDialog}
                >
                  Manage access
                </button>
              </div>
            </details>
          )}
        </div>
        <div className="ml-auto flex flex-wrap gap-3 items-center">
          {saved && <span className="text-green-400 text-sm">✓ Saved</span>}
          <button
            className={`btn-ghost text-sm ${board.finalJeopardy ? 'bg-jeopardy-gold text-jeopardy-dark' : ''}`}
            onClick={() => setEditingFinal(true)}
          >
            ⚡ Final Jeopardy{board.finalJeopardy ? ' ✓' : ''}
          </button>
          <button className="btn-primary" onClick={() => save(board)} disabled={saving || deleting}>
            {saving ? 'Saving...' : 'Save'}
          </button>
          <button
            className="btn-ghost"
            onClick={exportBoard}
            disabled={saving || deleting || exporting}
            title="Download the last saved version of this board"
          >
            {exporting ? 'Exporting…' : '↓ Export'}
          </button>
          <button className="btn-ghost" onClick={() => navigate(`/host/${board.id}`)}>▶ Host Game</button>
        </div>
      </div>
      {exportError && <p role="alert" className="px-4 py-2 text-sm text-red-400">{exportError}</p>}

      {board.canShare && (
        <>
          <dialog
            ref={accessDialog}
            aria-labelledby="board-access-title"
            className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-gray-600 bg-gray-900 p-5 text-white shadow-xl backdrop:bg-black/70"
            onCancel={event => { if (sharing) event.preventDefault(); }}
            onClose={() => boardActionsTrigger.current?.focus()}
          >
            <h2 id="board-access-title" className="text-xl font-bold">Manage access</h2>
            <form className="mt-4" onSubmit={event => {
              event.preventDefault();
              void saveAccess();
            }}>
              <fieldset disabled={sharing || deleting} className="space-y-2">
                <legend className="mb-2 text-sm text-gray-300">Who can access this board?</legend>
                <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-gray-700 p-3 has-[:checked]:border-jeopardy-gold">
                  <input type="radio" name="board-access" className="mt-1 accent-jeopardy-gold"
                    aria-labelledby="access-private-label" aria-describedby="access-private-description"
                    checked={!draftShared} onChange={() => setDraftShared(false)} />
                  <span>
                    <span id="access-private-label" className="block font-bold">Only me</span>
                    <span id="access-private-description" className="block text-sm text-gray-300">The board is private to you.</span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-gray-700 p-3 has-[:checked]:border-jeopardy-gold">
                  <input type="radio" name="board-access" className="mt-1 accent-jeopardy-gold"
                    aria-labelledby="access-shared-label" aria-describedby="access-shared-description"
                    checked={draftShared} onChange={() => setDraftShared(true)} />
                  <span>
                    <span id="access-shared-label" className="block font-bold">All signed-in hosts</span>
                    <span id="access-shared-description" className="block text-sm text-gray-300">
                      Other hosts can find it under Shared boards, edit it, and host games with it.
                    </span>
                  </span>
                </label>
              </fieldset>
              {sharingError && <p role="alert" className="mt-3 text-sm text-red-400">{sharingError}</p>}
              <div className="mt-5 flex flex-wrap justify-end gap-2">
                <button type="button" className="btn-ghost" disabled={sharing}
                  onClick={() => accessDialog.current?.close()}>Cancel</button>
                <button type="submit" className="btn-primary disabled:opacity-50"
                  disabled={draftShared === shared || sharing || deleting}>
                  {sharing ? 'Saving access…' : 'Save access'}
                </button>
              </div>
            </form>
          </dialog>
          <div role="status" className="pointer-events-none fixed inset-x-4 bottom-4 z-20 flex justify-center">
            {sharingNotice && <p className="rounded-lg border border-gray-600 bg-gray-900 px-4 py-2 text-sm text-white shadow-xl">{sharingNotice}</p>}
          </div>
        </>
      )}
      {saveError && <p role="alert" className="px-4 py-2 text-sm text-red-400">{saveError}</p>}

      {/* Round tabs */}
      <div className="px-4 py-2 bg-gray-900 border-b border-gray-800 flex gap-2 items-center flex-wrap">
        {board.rounds.map((r, i) => (
          <button
            key={r.id}
            onClick={() => setRoundIdx(i)}
            className={`text-sm px-3 py-1 rounded font-bold transition-colors ${i === roundIdx ? 'bg-jeopardy-gold text-jeopardy-dark' : 'bg-gray-800 text-gray-400 hover:text-white'}`}
          >
            {r.name || `Round ${i + 1}`}
          </button>
        ))}
        <button className="text-sm text-gray-400 hover:text-white px-2" onClick={addRound}>+ Add round</button>
        <div className="ml-auto flex gap-2 items-center">
          <input
            className="w-40 bg-gray-800 border border-gray-600 rounded px-2 py-1 text-sm text-white"
            placeholder="Round name"
            value={round.name ?? ''}
            onChange={e => renameRound(e.target.value)}
          />
          <button className="text-xs text-gray-400 hover:text-white px-2 py-1" onClick={() => moveRound(-1)} disabled={roundIdx === 0}>←</button>
          <button className="text-xs text-gray-400 hover:text-white px-2 py-1" onClick={() => moveRound(1)} disabled={roundIdx === board.rounds.length - 1}>→</button>
          <button
            className="text-xs text-red-400 hover:text-red-200 px-2 py-1 disabled:opacity-30 disabled:cursor-not-allowed"
            onClick={removeRound}
            disabled={board.rounds.length <= 1}
          >Remove round</button>
          {board.isOwner && <button
            className="text-xs text-red-400 hover:text-red-200 px-2 py-1 disabled:opacity-30 disabled:cursor-not-allowed"
            onClick={deleteBoard}
            disabled={saving || sharing || deleting}
          >{deleting ? 'Deleting...' : 'Delete board'}</button>}
        </div>
      </div>
      {deleteError && <p role="alert" className="px-4 py-2 text-sm text-red-400">{deleteError}</p>}

      {/* Point values row */}
      <div className="px-4 py-2 bg-gray-900 border-b border-gray-800 flex gap-2 items-center">
        <span className="text-gray-400 text-sm mr-2">Point values:</span>
        {round.pointValues.map((v, i) => (
          <input
            key={i}
            type="number"
            className="w-20 bg-gray-800 border border-gray-600 rounded px-2 py-1 text-jeopardy-gold text-center text-sm"
            value={v}
            onChange={e => updatePointValue(i, Number(e.target.value))}
          />
        ))}
        <button className="text-sm text-gray-400 hover:text-white ml-2" onClick={addRow}>+ Add row</button>
      </div>

      {/* Board grid */}
      <div className="flex-1 overflow-auto p-4">
        <div className="overflow-x-auto">
          <table className="border-collapse table-fixed w-full" style={{ minWidth: `${Math.max(round.categories.length, 1) * 240 + 48}px` }}>
            <thead>
              <tr>
                {round.categories.map((cat, ci) => (
                  <th key={cat.id} className="p-1">
                    <div className="relative">
                      <input
                        className="w-full bg-jeopardy-blue border-4 border-black text-jeopardy-gold font-black text-center py-3 px-2 uppercase text-sm focus:outline-none focus:border-jeopardy-gold"
                        value={cat.name}
                        onChange={e => updateCategoryName(ci, e.target.value)}
                        placeholder="CATEGORY"
                      />
                      <button
                        className="absolute top-1 right-1 text-red-400 hover:text-red-200 text-xs"
                        onClick={() => removeCategory(ci)}
                      >✕</button>
                    </div>
                  </th>
                ))}
                <th className="p-1 w-12">
                  <button
                    className="w-full bg-gray-800 border-2 border-dashed border-gray-600 text-gray-400 hover:text-white hover:border-gray-400 py-3 px-2 text-2xl font-bold transition-colors"
                    onClick={addCategory}
                  >+</button>
                </th>
              </tr>
            </thead>
            <tbody>
              {round.pointValues.map((pv, qi) => (
                <tr key={qi}>
                  {round.categories.map((cat, ci) => {
                    const q = cat.questions[qi];
                    if (!q) return <td key={ci} />;
                    const hasContent = q.clue || q.response || q.mediaUrl || q.responseMediaUrl || q.clueAudioUrl;
                    return (
                      <td key={cat.id} className="p-1 align-top">
                        <button
                          className={`w-full h-64 flex flex-col gap-3 overflow-hidden border-4 border-black p-3 text-left transition-all hover:brightness-125 focus-visible:outline focus-visible:outline-2 focus-visible:outline-jeopardy-gold
                            ${hasContent ? 'bg-jeopardy-blue text-jeopardy-gold' : 'bg-gray-800 border-dashed border-gray-600 text-gray-500'}`}
                          onClick={() => setEditingQuestion({ catIdx: ci, qIdx: qi })}
                        >
                          <span className="flex w-full shrink-0 items-center gap-2">
                            <span className="mr-auto text-xl font-black">{pv}</span>
                            {q.isDailyDouble && (
                              <span className="text-xs bg-yellow-500 text-black px-1 rounded">DD</span>
                            )}
                            {q.mediaType && (
                              <span className="text-xs">
                                {q.mediaType === 'image' ? '🖼' : q.mediaType === 'video' ? '🎬' : q.mediaType === 'audio' ? '🎵' : '▶'}
                              </span>
                            )}
                          </span>
                          <span className="flex min-h-0 w-full flex-1 flex-col font-sans text-sm leading-relaxed [overflow-wrap:anywhere]">
                            <span className="block shrink-0 text-xs font-bold uppercase tracking-wide text-gray-400">Clue</span>
                            <span className={`block min-h-0 overflow-y-auto whitespace-pre-wrap ${q.clue ? 'text-white' : 'text-gray-400 italic'}`}>
                              {q.clue || 'No clue text'}
                            </span>
                          </span>
                          <span className="flex min-h-0 w-full flex-1 flex-col border-t border-white/15 pt-2 font-sans text-sm leading-relaxed [overflow-wrap:anywhere]">
                            <span className="block shrink-0 text-xs font-bold uppercase tracking-wide text-gray-400">Response</span>
                            <span className={`block min-h-0 overflow-y-auto whitespace-pre-wrap ${q.response ? 'text-jeopardy-gold' : 'text-gray-400 italic'}`}>
                              {q.response || 'No response text'}
                            </span>
                          </span>
                        </button>
                      </td>
                    );
                  })}
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Question editor panel */}
      {editingQuestion && activeQ && (
        <QuestionEditor
          key={activeQ.id}
          question={activeQ}
          onChange={updates => updateQuestion(editingQuestion.catIdx, editingQuestion.qIdx, updates)}
          onClose={() => { save(board); setEditingQuestion(null); }}
        />
      )}

      {editingFinal && (
        <FinalJeopardyEditor
          finalJeopardy={board.finalJeopardy}
          onSave={saveFinalJeopardy}
          onRemove={removeFinalJeopardy}
          onClose={() => setEditingFinal(false)}
        />
      )}
    </div>
  );
}

function QuestionEditor({
  question, onChange, onClose
}: {
  question: Question;
  onChange: (u: Partial<Question>) => void;
  onClose: () => void;
}) {
  const [uploading, setUploading] = useState(false);

  return (
    <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4">
      <div className="bg-gray-900 border-2 border-jeopardy-gold rounded-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-gray-700">
          <h2 className="text-xl font-bold text-jeopardy-gold">{question.value} Question</h2>
          <button className="text-gray-400 hover:text-white text-2xl" onClick={onClose} disabled={uploading}>✕</button>
        </div>

        <div className="p-4 space-y-4">
          <fieldset className="rounded-lg border border-gray-700 bg-gray-800/30 p-4 space-y-3">
            <legend className="px-2 text-lg font-bold text-jeopardy-gold">Clue</legend>
            <div>
              <label className="block text-sm text-gray-400 mb-1">Clue (shown to contestants)</label>
              <textarea
                className="input-field h-24 resize-none"
                placeholder="This is the clue displayed on screen..."
                value={question.clue}
                onChange={e => onChange({ clue: e.target.value })}
              />
            </div>
            <MediaEditor
              disabled={uploading}
              label="Clue media (optional)"
              mediaType={question.mediaType}
              mediaUrl={question.mediaUrl}
              onChange={onChange}
              onUploadingChange={setUploading}
            />
            {question.mediaType === 'audio' && question.mediaUrl && <label className="flex items-center gap-2 text-sm text-gray-200">
              <input type="checkbox" checked={!!question.openBuzzersAfterAudio} disabled={uploading}
                onChange={event => onChange({ openBuzzersAfterAudio: event.target.checked })} />
              Open buzzers when audio ends
            </label>}
            <MediaEditor
              disabled={uploading}
              label="Clue recording (optional)"
              audioOnly
              mediaType={question.clueAudioUrl ? 'audio' : undefined}
              mediaUrl={question.clueAudioUrl}
              onChange={({ mediaUrl }) => onChange({ clueAudioUrl: mediaUrl })}
              onUploadingChange={setUploading}
            />
            <p className="text-sm text-gray-400">Plays when the clue is shown. Other clue audio and video wait until the reading finishes. Buzzers then open automatically, or wait for the clue audio if “Open buzzers when audio ends” is selected.</p>
          </fieldset>

          <fieldset className="rounded-lg border border-gray-700 bg-gray-800/30 p-4 space-y-3">
            <legend className="px-2 text-lg font-bold text-jeopardy-gold">Response</legend>
            <div>
              <label className="block text-sm text-gray-400 mb-1">Response (correct answer)</label>
              <textarea
                className="input-field resize-y"
                rows={3}
                placeholder="What is...?"
                value={question.response}
                onChange={e => onChange({ response: e.target.value })}
              />
            </div>
            <MediaEditor
              disabled={uploading}
              label="Response media (shown when the answer is revealed)"
              mediaType={question.responseMediaType}
              mediaUrl={question.responseMediaUrl}
              onChange={({ mediaType, mediaUrl }) => onChange({ responseMediaType: mediaType, responseMediaUrl: mediaUrl })}
              onUploadingChange={setUploading}
            />
          </fieldset>

          {/* Daily Double */}
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              className="w-5 h-5 accent-yellow-400"
              checked={!!question.isDailyDouble}
              onChange={e => onChange({ isDailyDouble: e.target.checked })}
            />
            <span className="text-yellow-400 font-bold">Daily Double</span>
          </label>
        </div>
      </div>
    </div>
  );
}
