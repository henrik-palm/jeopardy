import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Board, BoardSummary, EditableBoard } from '../shared/types.js';

const boardId = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const questionId = z.string().min(1);
const text = z.string().trim().min(1);
const clueContent = z.strictObject({
  clue: z.string(),
  response: z.string(),
  isDailyDouble: z.boolean().optional(),
});

const newRound = z.strictObject({
  name: text.optional(),
  pointValues: z.array(z.int().positive()).min(1),
  categories: z.array(z.strictObject({
    name: text,
    questions: z.array(clueContent).min(1),
  })),
}).refine(round => new Set(round.pointValues).size === round.pointValues.length, {
  path: ['pointValues'], message: 'Point values in a round must be distinct.',
}).refine(round => round.categories.every(category => category.questions.length === round.pointValues.length), {
  path: ['categories'], message: 'Each category needs one question per point value, in the same order.',
});

const boardChanged = 'This board has changed. Call get_board and review the current clue before editing again.';

function result(data: Record<string, unknown>): CallToolResult {
  return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
}

function getBackendOrigin(): string {
  const url = new URL(process.env.JEOPARDY_BACKEND_URL ?? 'http://127.0.0.1:3001');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Set JEOPARDY_BACKEND_URL to an HTTP(S) origin, such as http://127.0.0.1:3001.');
  }
  return url.origin;
}

async function main() {
  const origin = getBackendOrigin();
  const passcode = process.env.HOST_PASSCODE;

  async function boards<T>(path = '', options: RequestInit = {}): Promise<T> {
    const headers = new Headers(options.headers);
    headers.set('Accept', 'application/json');
    if (passcode) headers.set('X-Host-Passcode', passcode);
    if (options.body) headers.set('Content-Type', 'application/json');
    let response: Response;
    try {
      response = await fetch(`${origin}/api/boards${path}`, {
        ...options, headers, redirect: 'manual', signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error('Could not reach the Jeopardy backend. Check JEOPARDY_BACKEND_URL and verify the board state before retrying a write.');
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) {
        throw new Error('Host authentication failed. Check HOST_PASSCODE and use a standalone Jeopardy backend.');
      }
      if (response.status === 404) throw new Error('Board not found or unavailable to this host.');
      if (response.status === 409) throw new Error(boardChanged);
      throw new Error(`The Jeopardy backend returned HTTP ${response.status}.`);
    }
    return await response.json() as T;
  }

  const server = new McpServer({ name: 'jeopardy', version: '1.0.0' });

  server.registerTool('list_boards', {
    description: 'List the boards available to the configured Jeopardy host.',
    inputSchema: z.strictObject({}),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async () => result({ boards: await boards<BoardSummary[]>() }));

  server.registerTool('get_board', {
    description: 'Read an editable board, including its rounds, question IDs, answers, and updatedAt version.',
    inputSchema: z.strictObject({ boardId }),
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async ({ boardId }) => result({ board: await boards<EditableBoard>(`/${boardId}`) }));

  server.registerTool('create_board', {
    description: 'Create a board with optional rounds, categories, and clues. Each category lists its questions in point-value order. Omit rounds to create an empty board.',
    inputSchema: z.strictObject({
      name: text,
      rounds: z.array(newRound).min(1).optional(),
      finalJeopardy: z.strictObject({ category: text, clue: text, response: text }).optional(),
    }),
    annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ name, rounds, finalJeopardy }) => {
    const draft: Partial<Board> = {
      name,
      rounds: rounds?.map(round => ({
        id: randomUUID(),
        name: round.name,
        pointValues: round.pointValues,
        categories: round.categories.map(category => ({
          id: randomUUID(),
          name: category.name,
          questions: category.questions.map((question, index) => ({
            ...question, id: randomUUID(), value: round.pointValues[index],
          })),
        })),
      })),
      finalJeopardy,
    };
    return result({ board: await boards<EditableBoard>('', { method: 'POST', body: JSON.stringify(draft) }) });
  });

  server.registerTool('update_clue', {
    description: 'Edit the clue text, correct response, or Daily Double flag of a regular board question. Use the updatedAt version from the board you reviewed.',
    inputSchema: z.strictObject({
      boardId,
      questionId,
      roundIndex: z.int().nonnegative().optional().describe('Zero-based round index. Use it if a question ID appears in multiple rounds.'),
      updatedAt: z.string().min(1).describe('The exact updatedAt version returned with the board.'),
      changes: clueContent.partial().refine(changes => Object.keys(changes).length > 0, 'Specify at least one clue field.'),
    }),
    annotations: { idempotentHint: true, openWorldHint: false },
  }, async ({ boardId, questionId, roundIndex, updatedAt, changes }) => {
    const path = `/${boardId}`;
    const board = await boards<EditableBoard>(path);
    if (board.updatedAt !== updatedAt) throw new Error(boardChanged);
    const rounds = roundIndex === undefined ? board.rounds : board.rounds.slice(roundIndex, roundIndex + 1);
    const questions = rounds.flatMap(round => round.categories.flatMap(category => category.questions));
    const matches = questions.filter(question => question.id === questionId);
    if (matches.length === 0) throw new Error('Question not found on this board or in the selected round.');
    if (matches.length > 1) throw new Error('The question ID is ambiguous. Select the round or edit the clue in the board editor.');

    const question = Object.assign(matches[0], changes);
    const saved = await boards<EditableBoard>(path, {
      method: 'PUT',
      headers: { 'X-Board-Version': updatedAt },
      body: JSON.stringify({ rounds: board.rounds }),
    });
    return result({ boardId, updatedAt: saved.updatedAt, question });
  });

  await server.connect(new StdioServerTransport());
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Could not start the Jeopardy MCP server.');
  process.exitCode = 1;
});
