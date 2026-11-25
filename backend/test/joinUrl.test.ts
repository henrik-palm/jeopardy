import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Server, Socket } from 'socket.io';
import { registerSocketHandlers } from '../src/socket/socketHandler.js';
import { SOCKET_EVENTS as E } from '../src/shared/socketEvents.js';
import { normalizeJoinBaseUrl } from '../src/shared/joinUrl.js';
import * as gm from '../src/socket/gameManager.js';

test('join base URL accepts LAN addresses, ports, HTTPS and reset, rejecting invalid overrides', () => {
  const state = gm.createSession('board');
  try {
    for (const [input, expected] of [
      [' 192.168.1.42:5173 ', 'http://192.168.1.42:5173'],
      ['https://game.example.com/', 'https://game.example.com'],
      ['http://[fd00::1]:3001', 'http://[fd00::1]:3001'],
      ['', ''],
    ]) {
      assert.equal(gm.setPlayerJoinBaseUrl(state.roomCode, input), true);
      assert.equal(state.settings.playerJoinBaseUrl, expected);
    }
    gm.setPlayerJoinBaseUrl(state.roomCode, 'http://192.168.1.42:5173');
    for (const input of ['ftp://host', 'javascript:alert(1)', 'http://user:pass@host', 'http://host/buzz/ROOM', 'http://host?x=1', 'http://host#join', 'http://', null, 42]) {
      assert.throws(() => normalizeJoinBaseUrl(input));
      assert.equal(gm.setPlayerJoinBaseUrl(state.roomCode, input), false);
      assert.equal(state.settings.playerJoinBaseUrl, 'http://192.168.1.42:5173');
    }
  } finally {
    gm.deleteSession(state.roomCode);
  }
});

test('only room hosts can change the join URL and valid changes broadcast to displays', () => {
  let connect!: (socket: Socket) => void;
  const broadcasts: any[] = [];
  registerSocketHandlers({
    on: (_event: string, handler: typeof connect) => { connect = handler; },
    to: (room: string) => ({ emit: (event: string, state: unknown) => broadcasts.push({ room, event, state: structuredClone(state) }) }),
  } as unknown as Server);
  function client(hostRoom?: string) {
    const handlers = new Map<string, (...args: any[]) => void>();
    connect({ rooms: new Set(hostRoom ? [`host:${hostRoom}`] : []),
      on: (event: string, handler: (...args: any[]) => void) => handlers.set(event, handler),
    } as unknown as Socket);
    return (payload: unknown) => {
      let result: any;
      handlers.get(E.HOST_SET_JOIN_BASE_URL)!(payload, (value: any) => { result = value; });
      return result;
    };
  }
  const state = gm.createSession('board');
  const payload = { roomCode: state.roomCode, baseUrl: '192.168.1.42:5173' };
  try {
    assert.equal(client()(payload).ok, false);
    assert.equal(broadcasts.length, 0);
    const host = client(state.roomCode);
    assert.equal(host(payload).ok, true);
    assert.equal(broadcasts[0].room, state.roomCode);
    assert.equal(broadcasts[0].event, E.GAME_STATE);
    assert.equal(broadcasts[0].state.settings.playerJoinBaseUrl, 'http://192.168.1.42:5173');
    assert.equal(host({ ...payload, baseUrl: 'https://host/bad/path' }).ok, false);
    assert.equal(broadcasts.length, 1);
    assert.equal(host({ ...payload, baseUrl: '' }).ok, true);
    assert.equal(state.settings.playerJoinBaseUrl, '');
  } finally {
    gm.deleteSession(state.roomCode);
  }
});
