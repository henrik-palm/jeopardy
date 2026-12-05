import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type { Request, Response } from 'express';
import type { Server, Socket } from 'socket.io';
import { requireHostPasscode } from '../src/middleware/requireHostPasscode.js';
import { ssoOwnerId } from '../src/middleware/adminAuth.js';

const headers = (subject: string) => ({ 'x-jeopardy-admin': 'secret', 'x-auth-request-user': subject });
const owner = ssoOwnerId('https://sso.example', 'alice');

async function setup() {
  const previous = { ...process.env };
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'jeopardy-claim-entry-'));
  Object.assign(process.env, { DATA_DIR: dir, PROXY_AUTH_TOKEN: 'secret', SSO_ISSUER: 'https://sso.example' });
  await fs.mkdir(path.join(dir, 'boards'));
  await fs.writeFile(path.join(dir, 'boards/legacy.json'), JSON.stringify({
    id: 'legacy', name: 'Legacy', rounds: [], createdAt: '2026-01-01', updatedAt: '2026-01-01',
  }));
  return { dir, async cleanup() {
    for (const key of ['DATA_DIR', 'PROXY_AUTH_TOKEN', 'SSO_ISSUER']) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
    await fs.rm(dir, { recursive: true, force: true });
  } };
}

test('HTTP authentication claims legacy boards before continuing; missing identity cannot claim', async () => {
  const fixture = await setup();
  try {
    let status: number | undefined;
    let continued = false;
    const res = { status(code: number) { status = code; return this; }, json() {} } as unknown as Response;
    const request = (values: Record<string, string>) => ({ headers: values, header: () => undefined }) as unknown as Request;
    await requireHostPasscode(request({ 'x-jeopardy-admin': 'secret' }), res, () => { continued = true; });
    assert.equal(status, 401);
    assert.equal(continued, false);
    await assert.rejects(fs.readFile(path.join(fixture.dir, 'legacy-ownership.json')), { code: 'ENOENT' });
    await requireHostPasscode(request(headers('alice')), res, error => {
      assert.equal(error, undefined);
      continued = true;
    });
    assert.equal(continued, true);
    const board = JSON.parse(await fs.readFile(path.join(fixture.dir, 'boards/legacy.json'), 'utf8'));
    assert.equal(board.ownerId, owner);
  } finally { await fixture.cleanup(); }
});

test('a direct SSO host socket can be the first claimant; public sockets cannot reserve ownership', async () => {
  const fixture = await setup();
  const gm = await import('../src/socket/gameManager.js');
  let room: string | undefined;
  try {
    const { registerSocketHandlers } = await import('../src/socket/socketHandler.js');
    let connect!: (socket: Socket) => void;
    registerSocketHandlers({ on: (_event: string, handler: typeof connect) => { connect = handler; } } as unknown as Server);
    function client(values: Record<string, string>) {
      const handlers = new Map<string, (...args: any[]) => any>();
      const events: Array<{ event: string; payload: any }> = [];
      const rooms = new Set<string>();
      connect({ handshake: { headers: values }, rooms,
        on: (event: string, handler: (...args: any[]) => any) => handlers.set(event, handler),
        join: (name: string) => rooms.add(name),
        emit: (event: string, payload: any) => events.push({ event, payload }),
      } as unknown as Socket);
      return { handlers, events, rooms };
    }
    const publicClient = client({});
    await publicClient.handlers.get('host:create')!({ boardId: 'legacy' });
    assert.equal(publicClient.events.at(-1)?.event, 'error');
    await assert.rejects(fs.readFile(path.join(fixture.dir, 'legacy-ownership.json')), { code: 'ENOENT' });
    const alice = client(headers('alice'));
    const bob = client(headers('bob'));
    await Promise.all([
      alice.handlers.get('host:create')!({ boardId: 'legacy' }),
      bob.handlers.get('host:create')!({ boardId: 'legacy' }),
    ]);
    assert.equal(alice.events.at(-1)?.event, 'host:created');
    room = alice.events.at(-1)?.payload.roomCode;
    assert.ok(room);
    assert.ok(gm.ownsSession(room, owner));
    assert.equal(bob.events.at(-1)?.event, 'error');
    assert.equal(bob.rooms.size, 0);
  } finally {
    if (room) gm.deleteSession(room);
    await fixture.cleanup();
  }
});
