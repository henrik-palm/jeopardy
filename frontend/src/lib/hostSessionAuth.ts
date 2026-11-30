import { socket } from '../socket';
import { getStoredPasscode, hostFetch } from './hostAuth';

// Authorize before creating/resuming a room, including projection reconnects.
export async function emitHostSession(event: string, payload: Record<string, unknown>) {
  const response = await hostFetch('/api/host-auth');
  if (!response.ok) throw new Error('Host authentication required');
  const passcode = getStoredPasscode();
  socket.emit(event, { ...payload, ...(passcode ? { passcode } : {}) });
}
