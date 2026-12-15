import { mediaFixture } from './mediaFixtures.js';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import express from 'express';
import type { BoardSummary, EditableBoard } from '../src/shared/types.js';

test('stdio board tools preserve access checks, versioned saves, and backup media', { timeout: 15_000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jeopardy-mcp-'));
  const fileDir = path.join(dir, 'transfer');
  const passcode = 'mcp-test-passcode';
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(fileDir);
  const env = { ...process.env };
  process.env.DATA_DIR = dir;
  process.env.HOST_PASSCODE = passcode;
  delete process.env.PROXY_AUTH_TOKEN;
  t.after(() => { process.env = env; });
  const { default: boardsRouter } = await import('../src/routes/boards.js');
  const { serveMedia } = await import('../src/routes/serveMedia.js');
  const { default: mediaRouter } = await import('../src/routes/media.js');
  const { ssoOwnerId } = await import('../src/middleware/adminAuth.js');
  const storage = await import('../src/storage/boardStorage.js');
  const inaccessible = await storage.createBoard({ name: 'Private board' }, 'another-owner');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    // Model the trusted admin proxy after it verifies an SSO session cookie.
    if (req.headers.cookie === 'sso=alice' || req.headers.cookie === 'sso=bob') {
      req.headers['x-jeopardy-admin'] = 'test-proxy-secret';
      req.headers['x-auth-request-user'] = req.headers.cookie.slice(4);
    }
    next();
  });
  app.use('/api/media', mediaRouter);
  app.use('/media', serveMedia);
  let raceOnNextUpdate = false;
  app.use('/api/boards', async (req, _res, next) => {
    if (req.method === 'PUT' && raceOnNextUpdate) {
      raceOnNextUpdate = false;
      try {
        await storage.updateBoard(req.path.slice(1), { name: 'Saved by the editor' });
      } catch (error) {
        return next(error);
      }
    }
    next();
  }, boardsRouter);
  const http = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolve => http.close(() => resolve())));
  await new Promise<void>(resolve => http.once('listening', resolve));
  const address = http.address();
  assert.ok(address && typeof address !== 'string');

  async function connect(credentials: Record<string, string>) {
    const client = new Client({ name: 'test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', fileURLToPath(new URL('../src/mcp/index.ts', import.meta.url))],
      env: { JEOPARDY_BACKEND_URL: `http://127.0.0.1:${address.port}`, JEOPARDY_MCP_FILE_DIR: fileDir, ...credentials },
    });
    t.after(() => client.close());
    await client.connect(transport);
    return client;
  }

  const client = await connect({ HOST_PASSCODE: passcode });
  const toolNames = (await client.listTools()).tools.map(tool => tool.name).sort();
  assert.deepEqual(toolNames, ['create_board', 'delete_board', 'delete_media', 'download_media', 'export_board', 'get_board',
    'import_board', 'list_boards', 'set_board_sharing', 'update_board', 'update_clue', 'upload_media']);
  const guest = await connect({});
  assert.equal((await guest.callTool({ name: 'get_board', arguments: { boardId: inaccessible.id } })).isError, true);
  assert.equal((await client.callTool({ name: 'get_board', arguments: { boardId: inaccessible.id } })).isError, true);

  const created = await client.callTool({ name: 'create_board', arguments: {
    name: 'MCP test',
    rounds: [{ pointValues: [200], categories: [{ name: 'Science', questions: [{ clue: 'A red planet', response: 'Mars' }] }] }],
    finalJeopardy: { category: 'History', clue: 'First US president', response: 'George Washington' },
  } });
  assert.equal(created.isError, undefined);
  const boardId = (created.structuredContent?.board as EditableBoard).id;
  const listed = await client.callTool({ name: 'list_boards' });
  assert.deepEqual((listed.structuredContent?.boards as BoardSummary[]).map(board => board.id), [boardId]);

  // Legacy files synthesize a fresh round ID on each read. Clue IDs are stable.
  const { rounds, ...legacyBoard } = (await storage.getBoard(boardId))!;
  const { categories, pointValues } = rounds[0];
  categories[0].questions[0].clueAudioUrl = '/media/clue.mp3';
  await writeFile(path.join(dir, 'boards', `${boardId}.json`), JSON.stringify({ ...legacyBoard, categories, pointValues }));
  const read = await client.callTool({ name: 'get_board', arguments: { boardId } });
  const board = read.structuredContent?.board as EditableBoard;
  const questionId = board.rounds[0].categories[0].questions[0].id;
  const edit = { boardId, questionId, updatedAt: board.updatedAt, changes: { response: 'What is Mars?', isDailyDouble: true, openBuzzersAfterAudio: true } };
  const updated = await client.callTool({ name: 'update_clue', arguments: edit });
  assert.equal(updated.isError, undefined);
  assert.notEqual(updated.structuredContent?.updatedAt, board.updatedAt);
  const saved = (await storage.getBoard(boardId))!;
  assert.equal(saved.rounds[0].categories[0].questions[0].openBuzzersAfterAudio, true);
  assert.deepEqual(saved.rounds[0].categories[0].questions[0], { ...categories[0].questions[0], ...edit.changes });
  assert.deepEqual(saved.finalJeopardy, board.finalJeopardy);

  const stale = await client.callTool({ name: 'update_clue', arguments: edit });
  assert.equal(stale.isError, true);
  assert.match(JSON.stringify(stale.content), /board has changed/);
  raceOnNextUpdate = true;
  const raced = await client.callTool({ name: 'update_clue', arguments: {
    ...edit, updatedAt: saved.updatedAt, changes: { clue: 'Concurrent MCP edit' },
  } });
  assert.equal(raced.isError, true);
  assert.match(JSON.stringify(raced.content), /board has changed/);
  const latest = (await storage.getBoard(boardId))!;
  assert.equal(latest.name, 'Saved by the editor');
  assert.deepEqual(latest.rounds, saved.rounds);

  const call = (name: string, args: Record<string, unknown>, host = client) => host.callTool({ name, arguments: args });
  const audio = Buffer.from(mediaFixture('.mp3'));
  await writeFile(path.join(fileDir, 'clue.mp3'), audio);
  const uploaded = await call('upload_media', { filename: 'clue.mp3' });
  assert.equal(uploaded.isError, undefined, JSON.stringify(uploaded.content));
  const media = uploaded.structuredContent as { filename: string; url: string; mediaType: string };
  assert.equal(media.mediaType, 'audio');
  assert.deepEqual(await readFile(path.join(dir, 'media', media.filename)), audio);
  const download = await call('download_media', { source: media.url, filename: 'download.mp3' });
  assert.equal(download.isError, undefined, JSON.stringify(download.content));
  assert.deepEqual(await readFile(path.join(fileDir, 'download.mp3')), audio);
  assert.equal((await call('download_media', { source: media.filename })).structuredContent?.filename, media.filename);
  assert.deepEqual(await readFile(path.join(fileDir, media.filename)), audio);
  const overwrite = await call('download_media', { source: media.url, filename: 'download.mp3' });
  assert.equal(overwrite.isError, true);
  assert.match(JSON.stringify(overwrite.content), /new output filename/);
  assert.deepEqual(await readFile(path.join(fileDir, 'download.mp3')), audio);
  assert.equal((await call('download_media', { source: '/media/../clue.mp3' })).isError, true);
  assert.equal((await call('download_media', { source: media.url, filename: '../download.mp3' })).isError, true);
  await symlink(path.join(dir, 'media', media.filename), path.join(fileDir, 'link.mp3'));
  assert.equal((await call('upload_media', { filename: 'link.mp3' })).isError, true);
  assert.equal((await call('upload_media', { filename: '../clue.mp3' })).isError, true);

  const movedRound = latest.rounds[0];
  movedRound.name = 'Second round';
  movedRound.pointValues = [400];
  movedRound.categories[0].name = 'Astronomy';
  Object.assign(movedRound.categories[0].questions[0], { value: 400, clueAudioUrl: media.url });
  const changes = {
    name: 'Board with media',
    rounds: [{ name: 'New round', pointValues: [100], categories: [] }, movedRound],
    finalJeopardy: { category: 'History', clue: 'A clue', response: 'A response', timerSeconds: 45, clueAudioUrl: media.url },
  };
  const boardUpdate = { boardId, updatedAt: latest.updatedAt, changes };
  const fullEdit = await call('update_board', boardUpdate);
  assert.equal(fullEdit.isError, undefined, JSON.stringify(fullEdit.content));
  let edited = fullEdit.structuredContent?.board as EditableBoard;
  assert.equal(edited.name, changes.name);
  assert.equal(edited.rounds[1].id, movedRound.id);
  assert.equal(edited.rounds[1].categories[0].questions[0].value, 400);
  assert.deepEqual(edited.finalJeopardy, changes.finalJeopardy);
  assert.equal((await call('update_board', boardUpdate)).isError, true);

  const exported = await call('export_board', { boardId, filename: 'board.zip' });
  assert.equal(exported.isError, undefined, JSON.stringify(exported.content));
  const zip = await readFile(path.join(fileDir, 'board.zip'));
  assert.equal((await call('export_board', { boardId, filename: 'board.zip' })).isError, true);
  assert.deepEqual(await readFile(path.join(fileDir, 'board.zip')), zip);
  const imported = await call('import_board', { filename: 'board.zip' });
  assert.equal(imported.isError, undefined, JSON.stringify(imported.content));
  const restored = imported.structuredContent?.board as EditableBoard;
  assert.notEqual(restored.id, boardId);
  const restoredAudio = restored.rounds[1].categories[0].questions[0].clueAudioUrl!;
  assert.notEqual(restoredAudio, media.url);
  assert.equal(restoredAudio, restored.finalJeopardy?.clueAudioUrl);
  assert.deepEqual(await readFile(path.join(dir, restoredAudio)), audio);

  await writeFile(path.join(fileDir, 'legacy.json'), JSON.stringify({ ...legacyBoard, categories, pointValues }));
  const importedJson = await call('import_board', { filename: 'legacy.json' });
  assert.equal(importedJson.isError, undefined, JSON.stringify(importedJson.content));
  assert.equal((importedJson.structuredContent?.board as EditableBoard).rounds[0].categories[0].questions[0].id, questionId);

  const noFinal = await call('update_board', { boardId, updatedAt: edited.updatedAt, changes: { finalJeopardy: null } });
  assert.equal(noFinal.isError, undefined, JSON.stringify(noFinal.content));
  edited = noFinal.structuredContent?.board as EditableBoard;
  assert.equal(edited.finalJeopardy, undefined);
  const clearMedia = await call('update_clue', {
    boardId, questionId, updatedAt: edited.updatedAt, changes: { clueAudioUrl: null },
  });
  assert.equal(clearMedia.isError, undefined, JSON.stringify(clearMedia.content));
  assert.equal((await storage.getBoard(boardId))!.rounds[1].categories[0].questions[0].clueAudioUrl, undefined);
  assert.equal((await call('delete_media', { filename: media.filename })).isError, undefined);
  await assert.rejects(readFile(path.join(dir, 'media', media.filename)), { code: 'ENOENT' });
  assert.equal((await call('download_media', { source: media.url, filename: 'missing.mp3' })).isError, true);
  assert.equal((await readdir(fileDir)).some(name => name === 'missing.mp3' || name.startsWith('.jeopardy-')), false);
  assert.equal((await call('delete_board', { boardId: inaccessible.id })).isError, true);
  assert.equal((await call('delete_board', { boardId: restored.id })).isError, undefined);
  assert.equal(await storage.getBoard(restored.id), null);
  assert.equal((await call('set_board_sharing', { boardId, shared: true })).isError, true);

  const issuer = 'https://identity.example';
  process.env.PROXY_AUTH_TOKEN = 'test-proxy-secret';
  process.env.SSO_ISSUER = issuer;
  const ssoBoard = await storage.createBoard({ name: 'SSO board' }, ssoOwnerId(issuer, 'alice'));
  const alice = await connect({ JEOPARDY_SSO_COOKIE: 'sso=alice' });
  const bob = await connect({ JEOPARDY_SSO_COOKIE: 'sso=bob' });
  const sharing = { boardId: ssoBoard.id, shared: true };
  assert.equal((await call('set_board_sharing', sharing, bob)).isError, true);
  assert.equal((await call('set_board_sharing', sharing, alice)).structuredContent?.shared, true);
  assert.equal((await call('get_board', { boardId: ssoBoard.id }, bob)).isError, undefined);
  assert.equal((await call('set_board_sharing', { ...sharing, shared: false }, bob)).isError, true);
  assert.equal((await call('set_board_sharing', { ...sharing, shared: false }, alice)).structuredContent?.shared, false);
});
