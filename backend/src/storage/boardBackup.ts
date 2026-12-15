import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import crc32 from 'crc-32';
import { openPromise, type Entry, type ZipFile } from 'yauzl';
import yazl from 'yazl';
import { CONTENT_TYPE_BY_EXT, MAX_MEDIA_BYTES } from '../mediaTypes.js';
import type { Board } from '../types.js';
import { boardUploadDirectory, prepareBoardUploadDirectory } from './boardUploadDirectory.js';
import { MediaQuotaError, publishWithinMediaQuota } from './mediaQuota.js';
import { canReadUploadedMedia } from './mediaAccess.js';
import { matchesMediaFile } from './mediaValidation.js';
import { LOCAL_OWNER } from '../middleware/adminAuth.js';
import { createBoard } from './boardStorage.js';
import { MAX_BOARD_JSON_BYTES, MAX_BACKUP_CONTENT_BYTES } from '../shared/limits.js';

export { MAX_BACKUP_BYTES } from '../shared/limits.js';

const DATA_DIR = process.env.DATA_DIR ?? './data';
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const MANIFEST = 'board.json';
const VERSION = 1;
const MAX_ENTRIES = 10_000;

export class BoardBackupError extends Error {}

function mediaFilename(url: string): string {
  const filename = url.slice('/media/'.length);
  if (!/^[\w.-]{1,255}$/.test(filename) ||
      !Object.hasOwn(CONTENT_TYPE_BY_EXT, path.extname(filename).toLowerCase())) {
    throw new BoardBackupError(`Invalid uploaded media reference: ${url}`);
  }
  return filename;
}

function mediaReferences(board: Board) {
  const clues = board.rounds.flatMap(round => round.categories.flatMap(category => category.questions));
  const items = board.finalJeopardy ? [...clues, board.finalJeopardy] : clues;
  const fields = ['mediaUrl', 'clueAudioUrl', 'responseMediaUrl'] as const;
  return items.flatMap(item => fields.flatMap(field => {
    const url = item[field];
    return url?.startsWith('/media/') ? [{ item, field, filename: mediaFilename(url) }] : [];
  }));
}

function checkSize(entries: number, bytes: number) {
  if (entries > MAX_ENTRIES || bytes > MAX_BACKUP_CONTENT_BYTES) {
    throw new BoardBackupError('The board backup exceeds the 2 GiB or 10,000 file limit.');
  }
}

export async function exportBoardBackup(board: Board, userId = board.ownerId ?? LOCAL_OWNER) {
  validateBoard(board);
  const { ownerId: _ownerId, shared: _shared, ...portableBoard } = board;
  const manifest = Buffer.from(JSON.stringify({ version: VERSION, board: portableBoard }, null, 2));
  if (manifest.length > MAX_BOARD_JSON_BYTES) throw new BoardBackupError('The board JSON exceeds 10 MiB.');

  const filenames = new Set(mediaReferences(board).map(reference => reference.filename));
  const files = [];
  let bytes = manifest.length;
  checkSize(filenames.size + 1, bytes);
  for (const filename of filenames) {
    const localPath = path.join(MEDIA_DIR, filename);
    const stat = await fs.lstat(localPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!stat?.isFile() || !await canReadUploadedMedia(filename, userId)) throw new BoardBackupError(`Missing uploaded media: ${filename}`);
    if (stat.size > MAX_MEDIA_BYTES) throw new BoardBackupError(`Uploaded media exceeds 200 MiB: ${filename}`);
    bytes += stat.size;
    checkSize(filenames.size + 1, bytes);
    files.push({ filename, localPath });
  }

  const zip = new yazl.ZipFile();
  const output = zip.outputStream as PassThrough;
  zip.on('error', error => output.destroy(error));
  zip.addBuffer(manifest, MANIFEST, { compress: false });
  for (const { filename, localPath } of files) {
    zip.addFile(localPath, `media/${filename}`, { compress: false });
  }
  zip.end();
  return output;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isClue(value: unknown) {
  return isRecord(value) && typeof value.clue === 'string' && typeof value.response === 'string' &&
    [value.mediaUrl, value.clueAudioUrl, value.responseMediaUrl].every(url => url === undefined || typeof url === 'string');
}

function isCategory(value: unknown) {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string' &&
    Array.isArray(value.questions) && value.questions.every(question =>
      isRecord(question) && typeof question.id === 'string' && typeof question.value === 'number' && isClue(question));
}

function isRound(value: unknown) {
  return isRecord(value) && typeof value.id === 'string' &&
    Array.isArray(value.pointValues) && value.pointValues.every(points => typeof points === 'number') &&
    Array.isArray(value.categories) && value.categories.every(isCategory);
}

function validateBoard(board: unknown): asserts board is Board {
  if (!isRecord(board) || typeof board.name !== 'string' || !Array.isArray(board.rounds) || !board.rounds.every(isRound)) {
    throw new BoardBackupError('The backup contains invalid board data.');
  }
  const final = board.finalJeopardy;
  if (final != null && (!isRecord(final) || typeof final.category !== 'string' || !isClue(final))) {
    throw new BoardBackupError('The backup contains invalid board data.');
  }
}

async function* readEntry(zip: ZipFile, entry: Entry) {
  const stream = await zip.openReadStreamPromise(entry);
  let checksum = 0;
  for await (const chunk of stream) {
    checksum = crc32.buf(chunk, checksum);
    yield chunk as Buffer;
  }
  if ((checksum >>> 0) !== entry.crc32) throw new BoardBackupError(`Damaged backup file: ${entry.fileName}`);
}

async function readArchive(zip: ZipFile) {
  const files = new Map<string, Entry>();
  let manifest: Entry | undefined;
  let entries = 0;
  let bytes = 0;
  for await (const entry of zip.eachEntry()) {
    bytes += entry.uncompressedSize;
    checkSize(++entries, bytes);
    if (entry.fileName === MANIFEST && !manifest && entry.uncompressedSize <= MAX_BOARD_JSON_BYTES) {
      manifest = entry;
    } else if (entry.fileName.startsWith('media/') && entry.uncompressedSize <= MAX_MEDIA_BYTES) {
      const filename = mediaFilename(`/${entry.fileName}`);
      if (files.has(filename)) throw new BoardBackupError(`Duplicate media file: ${filename}`);
      files.set(filename, entry);
    } else {
      throw new BoardBackupError('The backup contains an unexpected, duplicate, or oversized file.');
    }
  }
  if (!manifest) throw new BoardBackupError('The backup is missing board.json.');
  const data: unknown = JSON.parse(await text(readEntry(zip, manifest)));
  if (!isRecord(data) || data.version !== VERSION) {
    throw new BoardBackupError('Unsupported board backup format or version.');
  }
  validateBoard(data.board);
  return { board: data.board, files };
}

export async function importBoardBackup(zipPath: string, ownerId = LOCAL_OWNER): Promise<Board> {
  await prepareBoardUploadDirectory();
  const staging = await fs.mkdtemp(path.join(boardUploadDirectory, 'import-'));
  const published: string[] = [];
  try {
    const zip = await openPromise(zipPath, { autoClose: false, strictFileNames: true });
    let board: Board;
    let mediaBytes = 0;
    const filenames = new Map<string, string>();
    try {
      const archive = await readArchive(zip);
      board = archive.board;
      const references = mediaReferences(board);
      for (const { filename } of references) {
        if (!archive.files.has(filename)) throw new BoardBackupError(`Backup is missing media: ${filename}`);
        filenames.set(filename, filenames.get(filename) ?? `${randomUUID()}${path.extname(filename)}`);
      }
      if (archive.files.size !== filenames.size) throw new BoardBackupError('The backup contains unreferenced media.');

      for (const [source, destination] of filenames) {
        const entry = archive.files.get(source)!;
        mediaBytes += entry.uncompressedSize;
        const staged = path.join(staging, destination);
        await pipeline(readEntry(zip, entry), createWriteStream(staged));
        if (!await matchesMediaFile(staged)) throw new BoardBackupError(`The uploaded media does not match its format: ${source}`);
      }
      for (const { item, field, filename } of references) {
        item[field] = `/media/${filenames.get(filename)}`;
      }
    } finally {
      const closed = once(zip, 'close');
      zip.close();
      await closed;
    }

    return await publishWithinMediaQuota(ownerId, mediaBytes, async () => {
      await fs.mkdir(MEDIA_DIR, { recursive: true });
      const ownersDir = path.join(DATA_DIR, 'media-owners');
      await fs.mkdir(ownersDir, { recursive: true });
      for (const filename of filenames.values()) {
        const destination = path.join(MEDIA_DIR, filename);
        await fs.rename(path.join(staging, filename), destination);
        published.push(destination);
        const ownerFile = path.join(ownersDir, `${filename}.json`);
        published.push(ownerFile);
        await fs.writeFile(ownerFile, JSON.stringify({ ownerId }), { flag: 'wx' });
      }
      return await createBoard(board, ownerId);
    });
  } catch (error) {
    await Promise.all(published.map(filename => fs.rm(filename, { force: true })));
    if (error instanceof MediaQuotaError) throw new BoardBackupError(error.message);
    throw error;
  } finally {
    await fs.rm(staging, { recursive: true, force: true })
      .catch(error => console.error('Could not remove board import staging directory:', error));
  }
}
