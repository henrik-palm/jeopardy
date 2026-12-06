import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import express from 'express';
import type { BoardSummary, EditableBoard } from '../src/shared/types.js';

test('stdio board tools preserve access checks and versioned editor saves', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'jeopardy-mcp-'));
  const passcode = 'mcp-test-passcode';
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { ...process.env };
  process.env.DATA_DIR = dir;
  process.env.HOST_PASSCODE = passcode;
  delete process.env.PROXY_AUTH_TOKEN;
  t.after(() => { process.env = env; });
  const { default: boardsRouter } = await import('../src/routes/boards.js');
  const storage = await import('../src/storage/boardStorage.js');
  const inaccessible = await storage.createBoard({ name: 'Private board' }, 'another-owner');
  const app = express();
  app.use(express.json());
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

  async function connect(password: string) {
    const client = new Client({ name: 'test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', fileURLToPath(new URL('../src/mcp/index.ts', import.meta.url))],
      env: { JEOPARDY_BACKEND_URL: `http://127.0.0.1:${address.port}`, HOST_PASSCODE: password },
    });
    t.after(() => client.close());
    await client.connect(transport);
    return client;
  }

  const client = await connect(passcode);
  const toolNames = (await client.listTools()).tools.map(tool => tool.name).sort();
  assert.deepEqual(toolNames, ['create_board', 'get_board', 'list_boards', 'update_clue']);
  const guest = await connect('');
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
  const edit = { boardId, questionId, updatedAt: board.updatedAt, changes: { response: 'What is Mars?', isDailyDouble: true } };
  const updated = await client.callTool({ name: 'update_clue', arguments: edit });
  assert.equal(updated.isError, undefined);
  assert.notEqual(updated.structuredContent?.updatedAt, board.updatedAt);
  const saved = (await storage.getBoard(boardId))!;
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
});
