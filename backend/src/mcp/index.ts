import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { CONTENT_TYPE_BY_EXT, EXT_BY_MIME, MAX_MEDIA_BYTES } from '../mediaTypes.js';
import { MAX_BACKUP_BYTES, MAX_BOARD_JSON_BYTES } from '../shared/limits.js';
import type { BoardSummary, EditableBoard } from '../shared/types.js';
import { clueChanges, finalJeopardy, legacyBoard, nonEmptyText, rounds, withBoardIds } from './boardSchemas.js';
import { boardFiles, localFilename, type RequestOptions } from './files.js';

const boardId = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const questionId = z.string().min(1);
const updatedAt = z.string().min(1).describe('The exact updatedAt version returned with the board.');
const boardChanged = 'This board has changed. Call get_board and review the current board before editing again.';
const zipFilename = localFilename.refine(name => path.extname(name).toLowerCase() === '.zip', 'Use a .zip filename.');

function result(data: Record<string, unknown>): CallToolResult {
  return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
}

function getBackendUrl(): URL {
  const url = new URL(process.env.JEOPARDY_BACKEND_URL ?? 'http://127.0.0.1:3001');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Set JEOPARDY_BACKEND_URL to an HTTP(S) origin, such as http://127.0.0.1:3001.');
  }
  return url;
}

async function main() {
  const { origin, protocol, hostname } = getBackendUrl();
  const passcode = process.env.HOST_PASSCODE;
  const cookie = process.env.JEOPARDY_SSO_COOKIE;
  if (passcode && cookie) throw new Error('Set HOST_PASSCODE for standalone mode or JEOPARDY_SSO_COOKIE for SSO mode.');
  if (cookie && protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) {
    throw new Error('Use an HTTPS admin origin for SSO.');
  }
  const files = boardFiles(process.env.JEOPARDY_MCP_FILE_DIR);

  async function request(endpoint: string, { timeoutMs = 15_000, ...options }: RequestOptions = {}) {
    const headers = new Headers(options.headers);
    if (!headers.has('Accept')) headers.set('Accept', 'application/json');
    if (passcode) headers.set('X-Host-Passcode', passcode);
    if (cookie) headers.set('Cookie', cookie);
    if (options.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    let response: Response;
    try {
      response = await fetch(`${origin}${endpoint}`, {
        ...options, headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new Error('Could not reach the Jeopardy backend. Check JEOPARDY_BACKEND_URL and verify the board state before retrying a write.');
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403 || (response.status >= 300 && response.status < 400)) {
        throw new Error('Host authentication or authorization failed. Check HOST_PASSCODE or the admin SSO session.');
      }
      if (response.status === 404) throw new Error('The board or media file is unavailable to this host.');
      if (response.status === 409) throw new Error(boardChanged);
      throw new Error(`The Jeopardy backend returned HTTP ${response.status}.`);
    }
    return response;
  }

  async function json<T>(endpoint: string, options?: RequestOptions): Promise<T> {
    return (await request(endpoint, options)).json() as Promise<T>;
  }

  function boards<T>(suffix = '', options?: RequestOptions) {
    return json<T>(`/api/boards${suffix}`, options);
  }

  function saveBoard(boardId: string, version: string, changes: object) {
    return boards<EditableBoard>(`/${boardId}`, {
      method: 'PUT',
      headers: { 'X-Board-Version': version },
      body: JSON.stringify(changes),
    });
  }

  const server = new McpServer({ name: 'jeopardy', version: '1.1.0' });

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
      name: nonEmptyText,
      rounds: rounds.optional(),
      finalJeopardy: finalJeopardy.optional(),
    }),
    annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ name, rounds, finalJeopardy }) => {
    const draft = { name, rounds: rounds && withBoardIds(rounds), finalJeopardy };
    return result({ board: await boards<EditableBoard>('', { method: 'POST', body: JSON.stringify(draft) }) });
  });

  server.registerTool('update_board', {
    description: 'Save a board name, replace its rounds, or set or remove Final Jeopardy. Omitted fields are preserved. For round edits, start with the rounds from get_board and preserve IDs of existing items. Supply null to remove Final Jeopardy.',
    inputSchema: z.strictObject({
      boardId,
      updatedAt,
      changes: z.strictObject({ name: z.string().optional(), rounds: rounds.optional(), finalJeopardy: finalJeopardy.nullable().optional() })
        .refine(changes => Object.keys(changes).length > 0, 'Specify at least one board field.'),
    }),
    annotations: { idempotentHint: true, openWorldHint: false },
  }, async ({ boardId, updatedAt, changes }) => {
    const board = await saveBoard(boardId, updatedAt, { ...changes, rounds: changes.rounds && withBoardIds(changes.rounds) });
    return result({ board });
  });

  server.registerTool('update_clue', {
    description: 'Edit a regular clue’s text, correct response, Daily Double flag, recording, or clue or answer media. Use null to clear a media field. Use the updatedAt version from the board you reviewed.',
    inputSchema: z.strictObject({
      boardId,
      questionId,
      roundIndex: z.int().nonnegative().optional().describe('Zero-based round index. Use it if a question ID appears in multiple rounds.'),
      updatedAt,
      changes: clueChanges,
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

    const question = Object.assign(matches[0], Object.fromEntries(
      Object.entries(changes).map(([field, value]) => [field, value ?? undefined]),
    ));
    const saved = await saveBoard(boardId, updatedAt, { rounds: board.rounds });
    return result({ boardId, updatedAt: saved.updatedAt, question });
  });

  server.registerTool('upload_media', {
    description: 'Upload an image, video, or audio file from JEOPARDY_MCP_FILE_DIR. Use the returned URL and media type in a separate board edit.',
    inputSchema: z.strictObject({ filename: localFilename, contentType: z.string().optional().describe('Override MIME type when the file extension is ambiguous.') }),
    annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ filename, contentType }) => {
    const extension = path.extname(filename).toLowerCase();
    const mime = contentType ?? CONTENT_TYPE_BY_EXT[extension === '.jpeg' ? '.jpg' : extension];
    if (!mime || !Object.hasOwn(EXT_BY_MIME, mime)) throw new Error('This media type is unsupported.');
    const media = await files.upload(filename, MAX_MEDIA_BYTES, mime, EXT_BY_MIME[mime],
      options => json<{ filename: string; url: string; mediaType: string }>('/api/media/upload', options));
    return result(media);
  });

  server.registerTool('download_media', {
    description: 'Download one uploaded image, video, or audio file from Jeopardy into JEOPARDY_MCP_FILE_DIR. Accepts the server filename or a /media/ URL path returned with a board. The output filename must be new.',
    inputSchema: z.strictObject({
      source: z.string().regex(/^(?:\/media\/)?[\w-][\w.-]*\.[a-zA-Z0-9]+$/),
      filename: localFilename.optional().describe('Local output filename. Defaults to the uploaded filename.'),
    }),
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ source, filename }) => {
    const uploadedFilename = path.posix.basename(source);
    return result(await files.download(filename ?? uploadedFilename, () => request(`/media/${uploadedFilename}`, {
      headers: { Accept: 'application/octet-stream, image/*, video/*, audio/*' },
      timeoutMs: 15 * 60_000,
    })));
  });

  server.registerTool('delete_media', {
    description: 'Permanently delete an uploaded file you own by its server filename. Clear board references first to avoid broken attachments.',
    inputSchema: z.strictObject({ filename: z.string().regex(/^[\w-]+\.[a-zA-Z0-9]+$/) }),
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async ({ filename }) => {
    await request(`/api/media/${filename}`, { method: 'DELETE' });
    return result({ filename, deleted: true });
  });

  server.registerTool('import_board', {
    description: 'Create a board from a backup ZIP or legacy board JSON file in JEOPARDY_MCP_FILE_DIR. A backup ZIP also restores its uploaded media.',
    inputSchema: z.strictObject({ filename: localFilename }),
    annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, async ({ filename }) => {
    const extension = path.extname(filename).toLowerCase();
    if (extension === '.zip') {
      const board = await files.upload(filename, MAX_BACKUP_BYTES, 'application/zip', '.zip',
        options => boards<EditableBoard>('/import', options));
      return result({ board });
    }
    if (extension !== '.json') throw new Error('Choose a board backup ZIP or JSON file.');
    const { name, rounds, categories, pointValues, finalJeopardy } = legacyBoard.parse(await files.readJson(filename, MAX_BOARD_JSON_BYTES));
    const importRounds = rounds ?? [{ categories: categories ?? [], pointValues: pointValues ?? [200, 400, 600, 800, 1000] }];
    const draft = { name, rounds: withBoardIds(importRounds), finalJeopardy: finalJeopardy ?? undefined };
    return result({ board: await boards<EditableBoard>('', { method: 'POST', body: JSON.stringify(draft) }) });
  });

  server.registerTool('export_board', {
    description: 'Save the latest board and its uploaded media as a backup ZIP in JEOPARDY_MCP_FILE_DIR. The output filename must be new.',
    inputSchema: z.strictObject({ boardId, filename: zipFilename }),
    annotations: { destructiveHint: false, openWorldHint: false },
  }, async ({ boardId, filename }) => {
    const backup = await files.download(filename, () => request(`/api/boards/${boardId}/backup`, {
      headers: { Accept: 'application/zip' }, timeoutMs: 15 * 60_000,
    }));
    return result(backup);
  });

  server.registerTool('set_board_sharing', {
    description: 'Change whether a board is shared with other signed-in hosts. Requires the board owner’s SSO session on the admin origin.',
    inputSchema: z.strictObject({ boardId, shared: z.boolean() }),
    annotations: { idempotentHint: true, openWorldHint: false },
  }, async ({ boardId, shared }) => {
    if (!cookie) throw new Error('Set JEOPARDY_SSO_COOKIE to change board sharing as the SSO owner.');
    const access = await boards<{ shared: boolean }>(`/${boardId}/sharing`, { method: 'PATCH', body: JSON.stringify({ shared }) });
    return result({ boardId, ...access });
  });

  server.registerTool('delete_board', {
    description: 'Permanently delete a board you own by ID.',
    inputSchema: z.strictObject({ boardId }),
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async ({ boardId }) => {
    await request(`/api/boards/${boardId}`, { method: 'DELETE' });
    return result({ boardId, deleted: true });
  });

  await server.connect(new StdioServerTransport());
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Could not start the Jeopardy MCP server.');
  process.exitCode = 1;
});
