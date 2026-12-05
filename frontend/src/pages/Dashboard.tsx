import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import type { BoardSummary } from '@shared/types';
import { hostFetch } from '../lib/hostAuth';
const API = '/api';


type OwnedGame = { roomCode: string; boardId: string; phase: string };

async function checkBackupResponse(response: Response, fallback: string) {
  if (response.ok) return;
  const data = await response.json().catch(() => null);
  throw new Error(typeof data?.error === 'string' ? data.error : fallback);
}

export default function Dashboard() {
  const [user, setUser] = useState<{ name: string } | null>(null);
  const [games, setGames] = useState<OwnedGame[]>([]);
  const [error, setError] = useState('');
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [backupStatus, setBackupStatus] = useState<{ type: 'import' } | { type: 'export'; id: string } | null>(null);
  const [backupError, setBackupError] = useState('');
  const importRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  async function fetchBoards() {
    try {
      const auth = await hostFetch(`${API}/host-auth`);
      if (!auth.ok) throw new Error('Sign in to your host account to continue.');
      const account = await auth.json();
      setUser(account.user);
      setGames(account.games ?? []);
      const res = await hostFetch(`${API}/boards`);
      if (!res.ok) throw new Error('Could not load boards.');
      setBoards(await res.json());
      setError('');
    } catch (error) { setError((error as Error).message); }
    finally { setLoading(false); }
  }

  useEffect(() => { fetchBoards(); }, []);

  async function handleCreate() {
    if (!newName.trim()) return;
    const res = await hostFetch(`${API}/boards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName.trim() }),
    });
    if (!res.ok) { setError('Could not create board.'); return; }
    const board = await res.json();
    setCreating(false);
    setNewName('');
    navigate(`/editor/${board.id}`);
  }

  async function handleImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupError('');
    setBackupStatus({ type: 'import' });
    try {
      let res: Response;
      if (file.name.toLowerCase().endsWith('.zip')) {
        const form = new FormData();
        form.append('file', file);
        res = await hostFetch(`${API}/boards/import`, { method: 'POST', body: form });
      } else {
        const data = JSON.parse(await file.text());
        res = await hostFetch(`${API}/boards`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...data, id: undefined, createdAt: undefined, updatedAt: undefined }),
        });
      }
      await checkBackupResponse(res, 'Could not import the board.');
      const board = await res.json();
      navigate(`/editor/${board.id}`);
    } catch (error) {
      setBackupError(error instanceof SyntaxError ? 'Choose a valid board JSON file or a backup ZIP.'
        : error instanceof Error ? error.message : 'Could not import the board.');
    } finally {
      setBackupStatus(null);
    }
  }

  async function handleExport(id: string, name: string) {
    setBackupError('');
    setBackupStatus({ type: 'export', id });
    try {
      const res = await hostFetch(`${API}/boards/${id}/backup`);
      await checkBackupResponse(res, 'Could not export the board.');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `${name.trim() || 'Board'}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : 'Could not export the board.');
    } finally {
      setBackupStatus(null);
    }

  }

  return (
    <div className="min-h-screen bg-jeopardy-dark p-6">
      {/* Header */}
      <div className="max-w-5xl mx-auto">
        <h1 className="text-5xl font-black text-center text-jeopardy-gold mb-2 tracking-widest" style={{ textShadow: '2px 2px 0 #000' }}>
          JEOPARDY!
        </h1>
        <p className="text-center text-gray-400 mb-8">{user ? `Signed in as ${user.name}` : 'Game Night Host Dashboard'}</p>
        {error && <p role="alert" className="text-center text-red-400 mb-4">{error}</p>}
        {games.length > 0 && <section className="mb-8">
          <h2 className="text-xl font-bold text-jeopardy-gold mb-3">My active games</h2>
          <div className="flex gap-3 flex-wrap">{games.map(game => <button key={game.roomCode} className="btn-ghost"
            onClick={() => navigate(`/host/${game.boardId}?room=${game.roomCode}`)}>
            Resume {boards.find(board => board.id === game.boardId)?.name ?? 'game'} · {game.roomCode} · {game.phase}
          </button>)}</div>
        </section>}
        {/* Actions row */}
        <div className="flex gap-3 mb-8 justify-center flex-wrap">
          <button className="btn-primary text-lg px-6 py-3" onClick={() => setCreating(true)}>
            + New Board
          </button>
          <button className="btn-ghost text-lg px-6 py-3" disabled={backupStatus !== null} onClick={() => importRef.current?.click()}>
            {backupStatus?.type === 'import' ? 'Importing…' : 'Import'}
          </button>
          <input ref={importRef} type="file" accept=".zip,.json" className="hidden" onChange={handleImport} />
        </div>
        {backupError && <p role="alert" className="text-center text-red-300 mb-6">{backupError}</p>}

        {/* Create modal */}
        {creating && (
          <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50">
            <div className="bg-gray-900 border-2 border-jeopardy-gold rounded-xl p-8 w-96">
              <h2 className="text-2xl font-bold text-jeopardy-gold mb-4">New Board</h2>
              <input
                autoFocus
                className="input-field mb-4"
                placeholder="Board name (e.g. Game Night #3)"
                value={newName}
                onChange={e => setNewName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleCreate(); if (e.key === 'Escape') setCreating(false); }}
              />
              <div className="flex gap-3">
                <button className="btn-primary flex-1" onClick={handleCreate}>Create & Edit</button>
                <button className="btn-ghost flex-1" onClick={() => setCreating(false)}>Cancel</button>
              </div>
            </div>
          </div>
        )}

        {/* Board list */}
        {loading ? (
          <p className="text-center text-gray-400">Loading boards...</p>
        ) : boards.length === 0 ? (
          <div className="text-center py-20">
            <p className="text-gray-400 text-xl mb-4">No boards yet.</p>
            <p className="text-gray-500">Create your first board to get started.</p>
          </div>
        ) : (
          [
            { title: 'My boards', boards: boards.filter(board => board.isOwner) },
            { title: 'Shared boards', boards: boards.filter(board => !board.isOwner) },
          ].map(group => group.boards.length > 0 && (
            <section key={group.title} className="mb-8">
              <h2 className="text-xl font-bold text-jeopardy-gold mb-3">{group.title}</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {group.boards.map(board => (
                  <BoardCard
                    key={board.id}
                    board={board}
                    savedRoom={games.find(game => game.boardId === board.id)?.roomCode ?? null}
                    onEdit={() => navigate(`/editor/${board.id}`)}
                    onHost={() => navigate(`/host/${board.id}`)}
                    onExport={() => handleExport(board.id, board.name)}
                    exportDisabled={backupStatus !== null}
                    exporting={backupStatus?.type === 'export' && backupStatus.id === board.id}
                  />
                ))}
              </div>
            </section>
          ))

        )}
      </div>
    </div>
  );
}

function BoardCard({
  board, savedRoom, onEdit, onHost, onExport, exportDisabled, exporting
}: {
  board: BoardSummary;
  savedRoom: string | null;
  onEdit: () => void;
  onHost: () => void;
  onExport: () => void;
  exportDisabled: boolean;
  exporting: boolean;
}) {
  const updated = new Date(board.updatedAt).toLocaleDateString();
  return (
    <div className="bg-gray-900 border-2 border-jeopardy-blue rounded-xl p-5 flex flex-col gap-3 hover:border-jeopardy-gold transition-colors">
      <div>
        <h3 className="text-xl font-bold text-white truncate">{board.name}</h3>
        <p className="text-gray-400 text-sm">Updated {updated}</p>
        <p className="text-gray-500 text-xs mt-1">{board.roundCount} round{board.roundCount === 1 ? '' : 's'}{board.hasFinal ? ' · Final ✓' : ''}{board.isOwner && board.shared ? ' · Shared' : ''}</p>
        {savedRoom && <p className="text-gray-400 text-sm mt-1">Saved room: {savedRoom}</p>}
      </div>
      <div className="flex gap-2 flex-wrap">
        <button className="btn-primary text-sm py-1 px-3" onClick={onHost}>{savedRoom ? '▶ Resume game' : '▶ Host'}</button>
        <button className="btn-ghost text-sm py-1 px-3" onClick={onEdit}>✏ Edit</button>
        <button className="btn-ghost text-sm py-1 px-3" disabled={exportDisabled} onClick={onExport}>
          {exporting ? 'Exporting…' : '↓ Export'}
        </button>
      </div>
    </div>
  );
}
