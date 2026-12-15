import fs from 'node:fs/promises';
import path from 'node:path';
import { LOCAL_OWNER } from '../middleware/adminAuth.js';
import { CONTENT_TYPE_BY_EXT } from '../mediaTypes.js';
import { getBoard, listBoards } from './boardStorage.js';

const dataDir = process.env.DATA_DIR ?? './data';

export function isUploadedMediaFilename(filename: string): boolean {
  return /^[\w-][\w.-]*\.[a-z0-9]+$/i.test(filename) && Object.hasOwn(CONTENT_TYPE_BY_EXT, path.extname(filename).toLowerCase());
}

export async function mediaOwner(filename: string): Promise<string> {
  const file = path.join(dataDir, 'media-owners', `${filename}.json`);
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')).ownerId;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return LOCAL_OWNER;
    throw error;
  }
}

export async function canReadUploadedMedia(filename: string, userId: string): Promise<boolean> {
  if (!isUploadedMediaFilename(filename)) return false;
  const ownerId = await mediaOwner(filename);
  if (ownerId === userId) return true;
  if (!ownerId || ownerId === LOCAL_OWNER || userId === LOCAL_OWNER) return false;

  // A file owner shares a file when a shared board they own references it.
  // Referencing someone else's filename on a new shared board grants no access.
  const url = `/media/${filename}`;
  for (const summary of await listBoards(userId)) {
    if (!summary.shared) continue;
    const board = await getBoard(summary.id);
    if (!board?.shared || board.ownerId !== ownerId) continue;
    const clues = board.rounds.flatMap(round => round.categories.flatMap(category => category.questions));
    if ([...clues, board.finalJeopardy].some(clue =>
      clue && [clue.mediaUrl, clue.clueAudioUrl, clue.responseMediaUrl].includes(url))) return true;
  }
  return false;
}
