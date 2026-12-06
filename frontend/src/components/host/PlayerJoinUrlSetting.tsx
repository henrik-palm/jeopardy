import { useEffect, useState } from 'react';
import { normalizeJoinBaseUrl, playerJoinUrl } from '@shared/joinUrl';
import { SOCKET_EVENTS } from '@shared/socketEvents';
import { socket } from '../../socket';

export default function PlayerJoinUrlSetting({ roomCode, baseUrl = '' }: { roomCode: string; baseUrl?: string }) {
  const [draft, setDraft] = useState(baseUrl);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { setDraft(baseUrl); }, [baseUrl, roomCode]);

  function save(event: React.FormEvent) {
    event.preventDefault();
    let normalized: string;
    try { normalized = normalizeJoinBaseUrl(draft); }
    catch {
      setError('Enter a base URL such as http://192.168.1.10:5173, without a path.');
      return;
    }
    setError('');
    setSaving(true);
    socket.timeout(5000).emit(SOCKET_EVENTS.HOST_SET_JOIN_BASE_URL, { roomCode, baseUrl: normalized },
      (err: Error | null, result: { ok: boolean; error?: string }) => {
        setSaving(false);
        if (err || !result?.ok) setError(result?.error || 'Could not save the join URL. Please try again.');
        else setDraft(normalized);
      });
  }

  return <form onSubmit={save} className="space-y-3">
    <label htmlFor="player-join-base-url" className="sr-only">Player join base URL</label>
    <p id="player-join-base-help" className="text-sm text-gray-300">Use the server’s local IP or hostname that players can reach, including the port if needed. Leave blank to use the current browser address.</p>
    <input id="player-join-base-url" type="text" value={draft} placeholder={window.location.origin}
      aria-describedby="player-join-base-help" aria-invalid={!!error}
      className="block min-h-11 w-full rounded bg-gray-800 px-3 py-2 text-base text-white"
      onChange={event => { setDraft(event.target.value); setError(''); }} />
    <button type="submit" disabled={saving} className="btn-ghost">{saving ? 'Saving…' : 'Save join URL'}</button>
    {error && <p role="alert" className="text-red-300 text-sm">{error}</p>}
    <p className="text-sm text-gray-300 break-all">Current player URL: {playerJoinUrl(roomCode, baseUrl || window.location.origin)}</p>
  </form>;
}
