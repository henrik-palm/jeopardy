import { mediaFixture } from './mediaFixtures.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Server, Socket } from 'socket.io';
import { getHostUser, isAdmin, ssoOwnerId } from '../src/middleware/adminAuth.js';

test('the first SSO host claims legacy resources and identities isolate boards, games and uploads', async () => {
  const previous = { ...process.env };
  const dir = await mkdtemp(path.join(tmpdir(), 'jeopardy-accounts-'));
  Object.assign(process.env, { DATA_DIR: dir, PROXY_AUTH_TOKEN: 'server-secret',
    HOST_PASSCODE: 'standalone-secret', SSO_ISSUER: 'https://identity.example' });
  const { registerSocketHandlers } = await import('../src/socket/socketHandler.js');
  const gm = await import('../src/socket/gameManager.js');
  const storage = await import('../src/storage/boardStorage.js');
  const { default: boardsRouter } = await import('../src/routes/boards.js');
  const { default: mediaRouter } = await import('../src/routes/media.js');
  const app = express();
  app.use(express.json());
  app.use('/boards', boardsRouter);
  app.use('/media', mediaRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = (subject: string) => ({ 'x-jeopardy-admin': 'server-secret', 'x-auth-request-user': subject });
  let connect!: (socket: Socket) => void;
  registerSocketHandlers({ on: (_event: string, callback: typeof connect) => { connect = callback; } } as unknown as Server);
  function client(requestHeaders: Record<string, string>) {
    const handlers = new Map<string, (...args: any[]) => any>();
    const rooms = new Set<string>();
    const events: Array<{ event: string; payload: any }> = [];
    connect({ handshake: { headers: requestHeaders }, rooms,
      on: (event: string, handler: (payload: any) => any) => handlers.set(event, handler),
      join: (room: string) => rooms.add(room),
      emit: (event: string, payload: unknown) => events.push({ event, payload }),
    } as unknown as Socket);
    return { handlers, rooms, events };
  }
  const created: string[] = [];
  try {
    assert.equal(isAdmin({}, 'standalone-secret'), false);
    assert.equal(isAdmin({ 'x-jeopardy-admin': 'server-secret' }), false, 'proxy proof without identity is insufficient');
    assert.equal(isAdmin({ 'x-auth-request-user': 'alice' }), false);
    assert.equal(isAdmin({ ...headers('alice'), 'x-jeopardy-admin': 'forged' }), false);
    assert.equal(isAdmin(headers('alice')), true);
    const aliceId = ssoOwnerId(process.env.SSO_ISSUER!, 'alice');
    const bobId = ssoOwnerId(process.env.SSO_ISSUER!, 'bob');
    assert.equal(getHostUser({ ...headers('alice'), 'x-auth-request-email': 'changed@example.com' })!.id, aliceId);
    const board = await storage.createBoard({ name: 'Alice board' }, aliceId);
    const other = await storage.createBoard({ name: 'Bob board' }, bobId);
    const legacy = await storage.createBoard({ name: 'Legacy' });
    await writeFile(path.join(dir, 'boards', `${legacy.id}.json`), JSON.stringify({ ...legacy, ownerId: undefined }));
    await mkdir(path.join(dir, 'media'), { recursive: true });
    await writeFile(path.join(dir, 'media', 'initial.mp3'), 'legacy media');
    for (const requestHeaders of [{}, { 'x-auth-request-user': 'alice' }]) {
      assert.equal((await fetch(`${base}/boards`, { headers: requestHeaders })).status, 401);
    }
    await assert.rejects(readFile(path.join(dir, 'legacy-ownership.json')), { code: 'ENOENT' });
    const listed = await fetch(`${base}/boards`, { headers: headers('alice') }).then(r => r.json());
    assert.deepEqual(new Set(listed.map((b: any) => b.id)), new Set([board.id, legacy.id]));
    assert.equal((await storage.getBoard(legacy.id))!.ownerId, aliceId);
    assert.equal(JSON.parse(await readFile(path.join(dir, 'media-owners', 'initial.mp3.json'), 'utf8')).ownerId, aliceId);
    assert.equal((await fetch(`${base}/boards/${legacy.id}`, { headers: headers('bob') })).status, 404);
    for (const id of [other.id]) {
      for (const method of ['GET', 'PUT', 'DELETE']) {
        assert.equal((await fetch(`${base}/boards/${id}`, { method, headers: headers('alice') })).status, 404);
      }
    }
    const imported = await fetch(`${base}/boards`, { method: 'POST',
      headers: { ...headers('alice'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Imported', ownerId: bobId, shared: true }) }).then(r => r.json());
    assert.equal(imported.ownerId, aliceId);
    assert.equal(imported.shared, undefined);
    const updated = await fetch(`${base}/boards/${board.id}`, { method: 'PUT',
      headers: { ...headers('alice'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Updated', ownerId: bobId }) }).then(r => r.json());
    assert.equal(updated.ownerId, aliceId);
    assert.equal(updated.name, 'Updated');
    assert.equal(await storage.getBoard('../escape'), null);

    const publicClient = client({});
    await publicClient.handlers.get('host:create')!({ boardId: board.id, passcode: 'standalone-secret' });
    assert.equal(publicClient.rooms.size, 0);
    const alice = client(headers('alice'));
    await alice.handlers.get('host:create')!({ boardId: board.id });
    const room = alice.events.at(-1)!.payload.roomCode;
    assert.ok(room);
    created.push(room);
    assert.ok(alice.rooms.has(`host:${room}`));
    assert.equal('ownerId' in alice.events.at(-1)!.payload.state, false, 'identity is not broadcast to players');
    assert.deepEqual(gm.listOwnedSessions(aliceId), [{ roomCode: room, boardId: board.id, phase: 'lobby' }]);
    assert.deepEqual(gm.listOwnedSessions(bobId), []);
    const bob = client(headers('bob'));
    for (const payload of [{ boardId: board.id }, { boardId: other.id, roomCode: room }]) {
      await bob.handlers.get('host:create')!(payload);
      assert.equal(bob.events.at(-1)?.event, 'error');
      assert.equal(bob.rooms.size, 0);
    }
    await bob.handlers.get('host:join')!({ roomCode: room });
    assert.equal(bob.rooms.size, 0);
    let denial: any;
    bob.handlers.get('host:set-mode')!({ roomCode: room, mode: 'individual' }, (result: any) => { denial = result; });
    assert.equal(denial.ok, false);
    assert.equal(gm.getSession(room)!.mode, 'teams');
    const projection = client(headers('alice'));
    await projection.handlers.get('host:join')!({ roomCode: room });
    assert.ok(projection.rooms.has(`host:${room}`));
    await projection.handlers.get('host:create')!({ boardId: board.id, roomCode: room });
    assert.equal(projection.events.at(-1)!.payload.resumed, true);

    const boardUrl = `${base}/boards/${board.id}`;
    const jsonHeaders = (subject: string) => ({ ...headers(subject), 'Content-Type': 'application/json' });
    const share = (subject: string, shared: boolean) => fetch(`${boardUrl}/sharing`, {
      method: 'PATCH', headers: jsonHeaders(subject), body: JSON.stringify({ shared }),
    });
    assert.equal((await share('bob', true)).status, 404);
    assert.equal((await share('alice', true)).status, 200);
    assert.equal((await fetch(boardUrl)).status, 401);
    const sharedList = await fetch(`${base}/boards`, { headers: headers('bob') }).then(r => r.json());
    const sharedSummary = sharedList.find((summary: { id: string }) => summary.id === board.id);
    assert.equal(sharedSummary.shared, true);
    assert.equal(sharedSummary.isOwner, false);
    const bobBoard = await fetch(boardUrl, { headers: headers('bob') }).then(r => r.json());
    assert.equal(bobBoard.canShare, false);
    assert.equal(bobBoard.ownerId, undefined);
    const edit = (name: string) => fetch(boardUrl, {
      method: 'PUT',
      headers: { ...jsonHeaders('bob'), 'X-Board-Version': bobBoard.updatedAt },
      body: JSON.stringify({ name, ownerId: bobId, shared: false }),
    });
    const edits = await Promise.all([edit('Bob edit'), edit('Concurrent edit')]);
    assert.deepEqual(edits.map(response => response.status).sort(), [200, 409]);
    const edited = await storage.getBoard(board.id);
    assert.equal(edited?.shared, true);
    assert.equal(edited?.ownerId, aliceId);
    assert.equal((await share('bob', false)).status, 404);
    assert.equal((await fetch(boardUrl, { method: 'DELETE', headers: headers('bob') })).status, 404);

    await bob.handlers.get('host:create')!({ boardId: board.id, roomCode: room });
    assert.equal(bob.events.at(-1)?.event, 'error');
    await bob.handlers.get('host:create')!({ boardId: board.id });
    const bobRoom = bob.events.at(-1)!.payload.roomCode;
    assert.ok(bobRoom && bobRoom !== room);
    created.push(bobRoom);
    assert.equal(gm.ownsSession(bobRoom, bobId), true);

    assert.equal((await share('alice', false)).status, 200);
    assert.equal((await fetch(boardUrl, { headers: headers('bob') })).status, 404);
    assert.equal((await edit('Edit after revocation')).status, 404);
    await bob.handlers.get('host:create')!({ boardId: board.id });
    assert.equal(bob.events.at(-1)?.event, 'error');

    gm.deleteSession(room);
    assert.deepEqual(gm.listOwnedSessions(aliceId), []);

    const form = new FormData();
    form.append('file', new Blob([mediaFixture('.mp3')], { type: 'audio/mpeg' }), 'clue.mp3');
    const upload = await fetch(`${base}/media/upload`, { method: 'POST', headers: headers('alice'), body: form }).then(r => r.json());
    assert.ok(upload.filename);
    assert.equal((await fetch(`${base}/media/${upload.filename}`, { method: 'DELETE', headers: headers('bob') })).status, 404);
    assert.equal((await fetch(`${base}/media/${upload.filename}`, { method: 'DELETE', headers: headers('alice') })).status, 204);
    await writeFile(path.join(dir, 'media', 'legacy.mp3'), 'legacy media');
    assert.equal((await fetch(`${base}/media/legacy.mp3`, { method: 'DELETE', headers: headers('alice') })).status, 404);

    assert.equal((await fetch(`${base}/media/initial.mp3`, { method: 'DELETE', headers: headers('bob') })).status, 404);
    assert.equal((await fetch(`${base}/media/initial.mp3`, { method: 'DELETE', headers: headers('alice') })).status, 204);
    assert.equal((await storage.getBoard(legacy.id))!.ownerId, aliceId);
    assert.equal((await storage.getBoard(other.id))!.ownerId, bobId);
    delete process.env.PROXY_AUTH_TOKEN;
    assert.equal(isAdmin({}, 'standalone-secret'), true);
    assert.equal(isAdmin({}), false);
    assert.deepEqual(await storage.listBoards('local'), [], 'standalone cannot read SSO-owned boards');
  } finally {
    created.forEach(room => gm.deleteSession(room));
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const key of ['DATA_DIR', 'PROXY_AUTH_TOKEN', 'HOST_PASSCODE', 'SSO_ISSUER']) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
    await rm(dir, { recursive: true, force: true });
  }
});
