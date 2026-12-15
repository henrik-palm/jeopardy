import { mediaFixture } from './mediaFixtures.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import express from 'express';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import type { BoardSummary, EditableBoard } from '../src/shared/types.js';

test('HTTP MCP authenticates every request and uses the board API user identity', { timeout: 15_000 }, async t => {
  const data = await mkdtemp(path.join(tmpdir(), 'jeopardy-http-mcp-'));
  const env = { ...process.env };
  const passcode = 'standalone-test-passcode';
  process.env.DATA_DIR = data;
  process.env.HOST_PASSCODE = passcode;
  delete process.env.PROXY_AUTH_TOKEN;
  t.after(async () => {
    process.env = env;
    await rm(data, { force: true, recursive: true });
  });
  const { httpMcpRouter } = await import('../src/mcp/http.js');
  const { default: boardsRouter } = await import('../src/routes/boards.js');
  const { default: mediaRouter } = await import('../src/routes/media.js');
  const { createBoard } = await import('../src/storage/boardStorage.js');
  const { ssoOwnerId } = await import('../src/middleware/adminAuth.js');
  let publicJwk: JWK;

  async function listen(settings: (origin: string) => NodeJS.ProcessEnv) {
    const app = express();
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeIdleConnections();
    }));
    await once(server, 'listening');
    const bound = server.address();
    assert.ok(bound && typeof bound !== 'string');
    const origin = `http://127.0.0.1:${bound.port}`;
    app.get('/test-jwks', (_req, res) => res.json({ keys: [publicJwk] }));
    app.use(httpMcpRouter(() => origin, settings(origin)));
    app.use(express.json());
    app.use('/api/boards', boardsRouter);
    app.use('/api/media', mediaRouter);
    return new URL('/mcp', origin);
  }

  async function connect(endpoint: URL, token: string) {
    const transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    const client = new Client({ name: 'jeopardy-http-test', version: '1.0.0' });
    t.after(() => client.close());
    await client.connect(transport);
    assert.equal(transport.sessionId, undefined);
    return client;
  }

  const disabled = await listen(() => ({}));
  assert.equal((await fetch(disabled, { method: 'POST' })).status, 404);

  const local = await listen(origin => ({ JEOPARDY_MCP_URL: `${origin}/mcp`, HOST_PASSCODE: passcode }));
  assert.equal((await fetch(local, { method: 'POST' })).status, 401);
  assert.equal((await fetch(local, { headers: { Authorization: `Bearer ${passcode}` } })).status, 405);
  assert.equal((await fetch(local, { method: 'POST', headers: { Origin: 'https://other.example', Authorization: `Bearer ${passcode}` } })).status, 403);
  const localClient = await connect(local, passcode);
  assert.equal((await localClient.listTools()).tools.length, 12);
  const created = await localClient.callTool({ name: 'create_board', arguments: { name: 'Standalone board' } });
  assert.equal((created.structuredContent?.board as EditableBoard).name, 'Standalone board');
  assert.equal((await fetch(local, { method: 'POST' })).status, 401);

  const issuer = 'https://identity.example/realm';
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  publicJwk = { ...await exportJWK(publicKey), kid: 'test-key' };
  const transferRoot = path.join(data, 'transfers');
  process.env.SSO_ISSUER = issuer;
  process.env.PROXY_AUTH_TOKEN = 'internal-proxy-proof';
  const hosted = await listen(origin => ({
    JEOPARDY_MCP_URL: `${origin}/mcp`, JEOPARDY_MCP_JWKS_URL: `${origin}/test-jwks`,
    JEOPARDY_MCP_HTTP_FILE_DIR: transferRoot, SSO_ISSUER: issuer, PROXY_AUTH_TOKEN: process.env.PROXY_AUTH_TOKEN,
  }));
  const metadataUrl = new URL('/.well-known/oauth-protected-resource/mcp', hosted);
  const metadata = await fetch(metadataUrl);
  assert.deepEqual(await metadata.json(), {
    resource: hosted.href, authorization_servers: [issuer], bearer_methods_supported: ['header'], scopes_supported: ['jeopardy:mcp'],
  });
  const forged = await fetch(hosted, { method: 'POST', headers: {
    'X-Jeopardy-Admin': 'internal-proxy-proof', 'X-Auth-Request-User': 'alice',
  } });
  assert.equal(forged.status, 401);
  assert.ok(forged.headers.get('WWW-Authenticate')?.includes(metadataUrl.href));

  function token(subject: string, audience = hosted.href, scope = 'jeopardy:mcp', expiration = '5m') {
    return new SignJWT({ scope }).setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
      .setIssuer(issuer).setAudience(audience).setSubject(subject).setExpirationTime(expiration).sign(privateKey);
  }
  const attempt = (credential: string) => fetch(hosted, { method: 'POST', headers: { Authorization: `Bearer ${credential}` } });
  assert.equal((await attempt(await token('alice', 'https://other.example/mcp'))).status, 401);
  assert.equal((await attempt(await token('alice', hosted.href, 'openid'))).status, 403);
  assert.equal((await attempt(await token('alice', hosted.href, 'jeopardy:mcp', '-1m'))).status, 401);

  const ownerId = ssoOwnerId(issuer, 'alice');
  const board = await createBoard({ name: 'Alice’s editor board' }, ownerId);
  const alice = await connect(hosted, await token('alice'));
  const bob = await connect(hosted, await token('bob'));
  const list = await alice.callTool({ name: 'list_boards' });
  assert.ok((list.structuredContent?.boards as BoardSummary[]).some(candidate => candidate.id === board.id && candidate.isOwner));
  const getBoard = { name: 'get_board', arguments: { boardId: board.id } };
  assert.equal((await bob.callTool(getBoard)).isError, true);
  const share = { name: 'set_board_sharing', arguments: { boardId: board.id, shared: true } };
  assert.equal((await alice.callTool(share)).structuredContent?.shared, true);
  assert.equal((await bob.callTool(getBoard)).isError, undefined);
  assert.equal((await bob.callTool(share)).isError, true);

  const aliceFiles = path.join(transferRoot, createHash('sha256').update(ownerId).digest('hex'));
  await mkdir(aliceFiles, { recursive: true });
  await writeFile(path.join(aliceFiles, 'recording.mp3'), mediaFixture('.mp3'));
  const upload = { name: 'upload_media', arguments: { filename: 'recording.mp3' } };
  assert.equal((await bob.callTool(upload)).isError, true);
  assert.equal((await alice.callTool(upload)).structuredContent?.mediaType, 'audio');
});
