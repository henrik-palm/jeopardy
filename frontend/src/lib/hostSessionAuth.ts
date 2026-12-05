import { socket } from '../socket';
import { getStoredPasscode, hostFetch } from './hostAuth';

// Authorize before creating/resuming a room, including projection reconnects.
export async function emitHostSession(event: string, payload: Record<string, unknown>, isCurrent = () => true) {
  const response = await hostFetch('/api/host-auth');
  if (!response.ok) throw new Error('Host authentication required');
  const account = await response.json();
  // SSO recovery uses server-owned rooms rather than another account's browser cache.
  if (event === 'host:create' && account.user?.sso) {
    const games = account.games as Array<{ roomCode: string; boardId: string }>;
    const requested = games.find(game => game.roomCode === payload.roomCode && game.boardId === payload.boardId);
    const game = requested ?? games.find(game => game.boardId === payload.boardId);
    payload = { ...payload, roomCode: game?.roomCode };
  }
  const passcode = getStoredPasscode();
  if (!isCurrent()) return;
  socket.emit(event, { ...payload, ...(passcode ? { passcode } : {}) });
}
