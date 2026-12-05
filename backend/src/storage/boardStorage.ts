import fs from 'fs/promises';
import path from 'path';
import { randomUUID as uuidv4 } from 'crypto';
import { canAccessBoard, LOCAL_OWNER, ownsBoard } from '../middleware/adminAuth.js';
import type { BoardSummary } from '../shared/types.js';
import type { Board, Round } from '../types.js';

const DATA_DIR = process.env.DATA_DIR ?? './data';
const BOARDS_DIR = path.join(DATA_DIR, 'boards');
const pendingWrites = new Map<string, Promise<void>>();

async function mutateBoard<T>(id: string, operation: () => Promise<T>): Promise<T> {
  const result = (pendingWrites.get(id) ?? Promise.resolve()).then(operation);
  const settled = result.then(() => {}, () => {});
  pendingWrites.set(id, settled);
  try {
    return await result;
  } finally {
    if (pendingWrites.get(id) === settled) pendingWrites.delete(id);
  }
}

async function writeBoard(board: Board) {
  const file = path.join(BOARDS_DIR, `${board.id}.json`);
  const tempFile = `${file}.tmp`;
  try {
    await fs.writeFile(tempFile, JSON.stringify(board, null, 2));
    await fs.rename(tempFile, file);
  } catch (error) {
    await fs.rm(tempFile, { force: true });
    throw error;
  }
}

async function ensureDir() {
  await fs.mkdir(BOARDS_DIR, { recursive: true });
}

// Migrates a legacy single-round board (top-level categories/pointValues) into
// the rounds[] shape. Idempotent — a board that already has rounds passes through.
export function normalizeBoard(raw: any): Board {
  if (Array.isArray(raw.rounds)) {
    const { categories, pointValues, ...rest } = raw;
    return rest as Board;
  }
  const round: Round = {
    id: uuidv4(),
    name: 'Jeopardy!',
    categories: raw.categories ?? [],
    pointValues: raw.pointValues ?? [200, 400, 600, 800, 1000],
  };
  const { categories, pointValues, ...rest } = raw;
  return { ...rest, rounds: [round] } as Board;
}

export function isRoundComplete(board: Board, answeredQuestions: string[], roundIndex: number): boolean {
  const round = board.rounds[roundIndex];
  if (!round) return true;
  const answered = new Set(answeredQuestions);
  return round.categories.every(c => c.questions.every(q => answered.has(q.id)));
}

export async function listBoards(userId?: string): Promise<BoardSummary[]> {
  await ensureDir();
  const files = await fs.readdir(BOARDS_DIR).catch(() => [] as string[]);
  const boards: BoardSummary[] = [];
  for (const file of files.filter(f => f.endsWith('.json'))) {
    try {
      const raw = await fs.readFile(path.join(BOARDS_DIR, file), 'utf-8');
      const board = normalizeBoard(JSON.parse(raw));
      if (userId !== undefined && !canAccessBoard(board, userId)) continue;
      boards.push({
        id: board.id,
        name: board.name,
        roundCount: board.rounds.length,
        hasFinal: !!board.finalJeopardy,
        createdAt: board.createdAt,
        updatedAt: board.updatedAt,
        isOwner: userId !== undefined && ownsBoard(board, userId),
        shared: board.shared === true,
      });
    } catch {}
  }
  return boards.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getBoard(id: string): Promise<Board | null> {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return null;
  await ensureDir();
  try {
    const raw = await fs.readFile(path.join(BOARDS_DIR, `${id}.json`), 'utf-8');
    return normalizeBoard(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function createBoard(data: Partial<Board> & { categories?: any; pointValues?: any }, ownerId = LOCAL_OWNER): Promise<Board> {
  await ensureDir();
  const now = new Date().toISOString();
  const normalized = normalizeBoard({ ...data, id: undefined });
  const board: Board = {
    id: uuidv4(),
    ownerId,
    name: data.name ?? 'New Board',
    rounds: normalized.rounds?.length ? normalized.rounds : [{ id: uuidv4(), name: 'Jeopardy!', categories: [], pointValues: [200, 400, 600, 800, 1000] }],
    createdAt: now,
    updatedAt: now,
    finalJeopardy: data.finalJeopardy,
  };
  await writeBoard(board);
  return board;
}

export async function updateBoard(
  id: string,
  data: Partial<Board> & { categories?: any; pointValues?: any },
  userId?: string,
  expectedVersion?: string,
): Promise<Board | 'conflict' | null> {
  return mutateBoard(id, async () => {
    const existing = await getBoard(id);
    if (!existing || (userId !== undefined && !canAccessBoard(existing, userId))) return null;
    if (expectedVersion !== undefined && expectedVersion !== existing.updatedAt) return 'conflict';
    const merged = normalizeBoard({ ...existing, ...data });
    const previousTime = Date.parse(existing.updatedAt) || 0;
    const updated: Board = {
      ...merged,
      id,
      ownerId: existing.ownerId ?? LOCAL_OWNER,
      shared: existing.shared,
      finalJeopardy: merged.finalJeopardy ?? undefined,
      updatedAt: new Date(Math.max(Date.now(), previousTime + 1)).toISOString(),
    };
    await writeBoard(updated);
    return updated;
  });
}

export async function setBoardSharing(id: string, userId: string, shared: boolean): Promise<Board | null> {
  return mutateBoard(id, async () => {
    const existing = await getBoard(id);
    if (!existing || userId === LOCAL_OWNER || !ownsBoard(existing, userId)) return null;
    const updated = { ...existing, id, shared };
    await writeBoard(updated);
    return updated;
  });
}

export async function deleteBoard(id: string, userId?: string): Promise<boolean> {
  return mutateBoard(id, async () => {
    const existing = await getBoard(id);
    if (!existing || (userId !== undefined && !ownsBoard(existing, userId))) return false;
    await fs.unlink(path.join(BOARDS_DIR, `${id}.json`));
    return true;
  });
}
