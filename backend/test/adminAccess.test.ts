import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Server, Socket } from 'socket.io';
import { isAdmin } from '../src/middleware/adminAuth.js';
import { registerSocketHandlers } from '../src/socket/socketHandler.js';
import * as gm from '../src/socket/gameManager.js';

// Exercise the same host entry points used by both dashboards and projections.
test('proxy mode rejects public host actions and passcode bypasses', () => {
  const previous = { ...process.env };
  process.env.PROXY_AUTH_TOKEN = 'server-secret';
  process.env.HOST_PASSCODE = 'standalone-secret';
  let connect!: (socket: Socket) => void;
  registerSocketHandlers({ on: (_event: string, callback: typeof connect) => { connect = callback; } } as unknown as Server);
  function client(headers: Record<string, string>) {
    const handlers = new Map<string, (payload: unknown) => void>();
    const rooms = new Set<string>();
    const events: Array<{ event: string; payload: any }> = [];
    connect({
      handshake: { headers }, rooms,
      on: (event: string, handler: (payload: unknown) => void) => handlers.set(event, handler),
      join: (room: string) => rooms.add(room),
      emit: (event: string, payload: unknown) => events.push({ event, payload }),
    } as unknown as Socket);
    return { handlers, rooms, events };
  }
  let room: string | undefined;
  try {
    assert.equal(isAdmin({}, 'standalone-secret'), false);
    assert.equal(isAdmin({ 'x-jeopardy-admin': 'forged' }), false);
    assert.equal(isAdmin({ 'x-jeopardy-admin': 'server-secret' }), true);
    const publicClient = client({});
    publicClient.handlers.get('host:create')!({ boardId: 'test', passcode: 'standalone-secret' });
    assert.equal(publicClient.events.at(-1)?.event, 'error');
    assert.equal(publicClient.rooms.size, 0);
    const admin = client({ 'x-jeopardy-admin': 'server-secret' });
    admin.handlers.get('host:create')!({ boardId: 'test' });
    room = admin.events.at(-1)?.payload.roomCode;
    assert.ok(room);
    assert.ok(admin.rooms.has(`host:${room}`));
    publicClient.handlers.get('host:join')!({ roomCode: room });
    assert.equal(publicClient.rooms.size, 0);
    const projection = client({ 'x-jeopardy-admin': 'server-secret' });
    projection.handlers.get('host:join')!({ roomCode: room });
    assert.ok(projection.rooms.has(`host:${room}`));
    delete process.env.PROXY_AUTH_TOKEN;
    assert.equal(isAdmin({}, 'standalone-secret'), true);
    assert.equal(isAdmin({}), false);
  } finally {
    if (room) gm.deleteSession(room);
    for (const key of ['PROXY_AUTH_TOKEN', 'HOST_PASSCODE']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});
