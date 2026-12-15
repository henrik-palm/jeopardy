import { z } from 'zod';
import type { Server } from 'socket.io';
import { SOCKET_EVENTS as E } from '../shared/socketEvents.js';
import { LIMITS } from '../shared/limits.js';

const id = z.string().min(1).max(128);
const name = z.string().trim().min(1).max(LIMITS.PLAYER_NAME_MAX);
const color = z.string().regex(/^#(?:[\da-f]{3}|[\da-f]{6})$/i);
const roomCode = z.string().regex(/^[A-Z0-9]{5}$/);
const passcode = z.string().max(512).optional();
const answer = z.string().max(LIMITS.ANSWER_MAX);
const number = z.number();
const host = { roomCode, expectedHostStage: z.string().max(512).optional() };
const player = { playerId: id };
const named = { name, color };

const fields: Record<string, z.ZodRawShape> = {
  [E.HOST_CREATE]: { boardId: id, roomCode: roomCode.optional(), passcode },
  [E.HOST_JOIN]: { roomCode, passcode },
  [E.GET_STATE]: { roomCode },
  [E.PLAYER_JOIN]: { roomCode, ...named },
  [E.PLAYER_REJOIN]: { roomCode, ...player, reconnectToken: z.string().max(128).optional() },
  [E.PLAYER_RENAME]: { newName: name },
  [E.DD_WAGER]: { amount: number },
  [E.FJ_WAGER]: { amount: number },
  [E.FJ_DRAFT]: { text: answer },
  [E.FJ_ANSWER]: { text: answer },
  [E.HOST_SET_MODE]: { mode: z.enum(['individual', 'teams']) },
  [E.HOST_SAVE_TEAM]: { id: id.optional(), ...named },
  [E.HOST_REMOVE_TEAM]: { teamId: id },
  [E.HOST_ASSIGN_TEAM]: { ...player, teamId: id.nullable() },
  [E.HOST_SET_CAPTAIN]: { ...player, teamId: id },
  [E.HOST_ADD_PLAYER]: named,
  [E.HOST_BUZZ_PLAYER]: player,
  [E.HOST_REMOVE_PLAYER]: player,
  [E.HOST_RENAME_PLAYER]: { ...player, newName: name },
  [E.HOST_SET_JOIN_BASE_URL]: { baseUrl: z.string().max(2048) },
  [E.HOST_SET_LOCKOUT]: { ms: number },
  [E.HOST_SET_ANSWER_TIME]: { seconds: number },
  [E.HOST_SET_DD_TIME]: { seconds: number },
  [E.HOST_LOBBY_BUZZER]: { action: z.enum(['open', 'reset']) },
  [E.HOST_OPEN_QUESTION]: { questionId: id, isDailyDouble: z.boolean() },
  [E.HOST_ACTIVATE_DD]: { boardHighValue: number },
  [E.HOST_DD_PICK_PLAYER]: player,
  [E.HOST_DD_OVERRIDE_WAGER]: { amount: number },
  [E.HOST_CLUE_RECORDING_ENDED]: { questionId: id, recordingId: id },
  [E.HOST_CLUE_AUDIO_ENDED]: { questionId: id, playbackId: id },
  [E.HOST_SCORE]: { ...player, delta: number, outcome: z.enum(['correct', 'wrong']).optional(), isDailyDouble: z.boolean().optional() },
  [E.HOST_SET_SCORE]: { ...player, score: number },
  [E.HOST_WRONG_REOPEN]: { ...player, delta: number },
  [E.HOST_FJ_RECORDING_ENDED]: { recordingId: id },
  [E.HOST_FJ_REVEAL_CLUE]: { force: z.boolean().optional() },
  [E.HOST_FJ_JUDGE]: { ...player, correct: z.boolean() },
  [E.HOST_FJ_SET_FOR_PLAYER]: { ...player, wager: number.optional(), answer: answer.optional() },
  [E.HOST_MEDIA_STATUS]: {
    mediaId: z.string().min(1).max(512), playing: z.boolean(), currentTime: number.optional(),
    duration: number.optional(), playbackRate: number.optional(), error: z.string().max(512).optional(),
  },
  [E.HOST_MEDIA_COMMAND]: {
    mediaId: z.string().min(1).max(512), action: z.enum(['play', 'pause', 'seek', 'seekTo', 'status']),
    value: number.optional(),
  },
};

const schemas = new Map(Object.values(E).filter(event => (event.startsWith('host:') && event !== E.HOST_CREATED) || Object.hasOwn(fields, event))
  .map(event => [event, z.object(event.startsWith('host:') ? { ...host, ...fields[event] } : fields[event])]));

export function isValidSocketEvent(event: string, args: unknown[]): boolean {
  if (event === E.BUZZ) return args.length === 0;
  const schema = schemas.get(event as typeof E[keyof typeof E]);
  return args.length === 1 && schema?.safeParse(args[0]).success === true;
}

const MAX_CONNECTIONS = 1000;
const MAX_CONNECTIONS_PER_PEER = 250;
const EVENTS_PER_SECOND = 60;
const JOIN_ATTEMPTS_PER_MINUTE = 12;
const joinEvents = new Set<string>([E.PLAYER_JOIN, E.PLAYER_REJOIN, E.HOST_CREATE, E.HOST_JOIN]);

export function applySocketLimits(io: Server) {
  const connections = new Map<string, number>();
  let total = 0;
  io.use((socket, next) => {
    // Use the transport peer. Forwarded addresses require an explicit proxy trust policy.
    const peer = socket.handshake.address;
    const count = connections.get(peer) ?? 0;
    if (total >= MAX_CONNECTIONS || count >= MAX_CONNECTIONS_PER_PEER) return next(new Error('Server busy'));
    total++;
    connections.set(peer, count + 1);
    socket.once('disconnect', () => {
      total--;
      const remaining = (connections.get(peer) ?? 1) - 1;
      if (remaining === 0) connections.delete(peer);
      else connections.set(peer, remaining);
    });
    let eventWindow = 0;
    let joinWindow = 0;
    let events = 0;
    let joins = 0;
    socket.use(([event, ...args], accept) => {
      const now = Date.now();
      if (now - eventWindow >= 1000) { eventWindow = now; events = 0; }
      if (now - joinWindow >= 60_000) { joinWindow = now; joins = 0; }
      const ack = typeof args.at(-1) === 'function' ? args.pop() : undefined;
      const tooMany = ++events > EVENTS_PER_SECOND || (joinEvents.has(event) && ++joins > JOIN_ATTEMPTS_PER_MINUTE);
      if (tooMany || !isValidSocketEvent(event, args)) {
        const error = tooMany ? 'Too many events' : 'Invalid event payload';
        if (typeof ack === 'function') ack({ ok: false, error });
        else if (!tooMany || events === EVENTS_PER_SECOND + 1 || joins === JOIN_ATTEMPTS_PER_MINUTE + 1) {
          socket.emit('error', { message: error });
        }
        return;
      }
      accept();
    });
    next();
  });
}
