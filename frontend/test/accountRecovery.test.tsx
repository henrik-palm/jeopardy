import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

test('SSO recovery selects owned rooms across devices and ignores another account’s browser cache', async () => {
  const testDir = dirname(fileURLToPath(import.meta.url));
  const tempDir = await mkdtemp(join(testDir, '.account-'));
  const originalFetch = globalThis.fetch;
  const originalStorage = globalThis.localStorage;
  const emitted: any[] = [];
  (globalThis as any).__accountSocket = { emit: (event: string, payload: any) => emitted.push({ event, payload }) };
  const games = [
    { roomCode: 'OWNED', boardId: 'board', phase: 'playing' },
    { roomCode: 'OTHER', boardId: 'board', phase: 'lobby' },
  ];
  Object.assign(globalThis, {
    localStorage: { getItem: () => null },
    fetch: async () => new Response(JSON.stringify({ user: { sso: true }, games })),
  });
  try {
    await build({
      entryPoints: [join(testDir, '../src/lib/hostSessionAuth.ts')],
      outfile: join(tempDir, 'auth.mjs'), bundle: true, platform: 'node', format: 'esm',
      plugins: [{ name: 'test-socket', setup(builder) {
        builder.onResolve({ filter: /\/socket$/ }, () => ({ path: 'socket', namespace: 'test' }));
        builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
          contents: 'export const socket = globalThis.__accountSocket;', loader: 'js',
        }));
      } }],
    });
    const { emitHostSession } = await import(pathToFileURL(join(tempDir, 'auth.mjs')).href);
    await emitHostSession('host:create', { boardId: 'board' });
    assert.equal(emitted.at(-1).payload.roomCode, 'OWNED', 'new device recovers a server-owned room');
    await emitHostSession('host:create', { boardId: 'board', roomCode: 'SOMEONE_ELSE' });
    assert.equal(emitted.at(-1).payload.roomCode, 'OWNED');
    await emitHostSession('host:create', { boardId: 'board', roomCode: 'OTHER' });
    assert.equal(emitted.at(-1).payload.roomCode, 'OTHER', 'explicit owned room selection is preserved');
    await emitHostSession('host:create', { boardId: 'new-board', roomCode: 'OWNED' });
    assert.equal(emitted.at(-1).payload.roomCode, undefined, 'different board starts a fresh game');
    await emitHostSession('host:join', { roomCode: 'PROJECTION' });
    assert.equal(emitted.at(-1).payload.roomCode, 'PROJECTION');
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.localStorage = originalStorage;
    delete (globalThis as any).__accountSocket;
    await rm(tempDir, { recursive: true, force: true });
  }
});
