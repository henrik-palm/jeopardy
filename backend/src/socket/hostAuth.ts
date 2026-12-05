import type { Socket } from 'socket.io';
import { getSession } from './gameManager.js';
import { hostStage } from '../shared/hostStage.js';

export const hostStageChanged = { ok: false, error: 'The game has moved on. Review the current stage and try again.' };
export const hostActionUnavailable = { ok: false, error: 'That action is unavailable at the current stage.' };

// A socket only earns host:<roomCode> membership via host:create/host:join,
// so this is the source of truth for "is this socket allowed to act as host here."
export function requireHost(socket: Socket, roomCode: string | undefined): boolean {
  return typeof roomCode === 'string' && socket.rooms.has(`host:${roomCode}`);
}

// Wraps a host:* handler so it refuses to run unless the socket is a member
// of host:<roomCode> — blocks a non-host socket from forging host events.
type HostAck = (result: { ok: boolean; error?: string }) => void;

export function onHost<T extends { roomCode: string }>(
  socket: Socket,
  event: string,
  handler: (payload: T, ack: HostAck | undefined, isCurrent: () => boolean) => void,
) {
  socket.on(event, (payload: T & { expectedHostStage?: string }, ack?: HostAck) => {
    if (!requireHost(socket, payload?.roomCode)) {
      const message = 'Not authorized as host for this room';
      if (ack) ack({ ok: false, error: message });
      else socket.emit('error', { message });
      return;
    }
    const isCurrent = () => {
      if (!requireHost(socket, payload.roomCode)) return false;
      if (payload.expectedHostStage === undefined) return true;
      const session = getSession(payload.roomCode);
      return !!session && hostStage(session) === payload.expectedHostStage;
    };
    if (!isCurrent()) return ack?.(hostStageChanged);
    return handler(payload, ack, isCurrent);
  });
}
