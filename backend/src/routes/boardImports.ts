import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { raw, Router, type Request, type Response } from 'express';
import { getHostUser } from '../middleware/adminAuth.js';
import { BACKUP_CHUNK_BYTES, MAX_BACKUP_BYTES } from '../shared/limits.js';
import { backupReservationBytes, CHUNK_REQUEST_TIMEOUT_MS, reserveTransfer } from '../storage/transferLimits.js';
import { BoardBackupError, importBoardBackup } from '../storage/boardBackup.js';

import { boardUploadDirectory, prepareBoardUploadDirectory } from '../storage/boardUploadDirectory.js';
const idleTimeoutMs = 60 * 60 * 1000;

type ImportStatus =
  | { status: 'uploading' | 'importing' }
  | { status: 'complete'; boardId: string }
  | { status: 'failed'; error: string };

type Upload = {
  ownerId: string;
  filename: string;
  size: number;
  nextChunk: number;
  writing: boolean;
  release: () => void;
  result: ImportStatus;
  expiry?: NodeJS.Timeout;
};

const uploads = new Map<string, Upload>();
const router = Router();

function ownerId(req: Request) {
  return getHostUser(req.headers, req.header('X-Host-Passcode'))!.id;
}

function findUpload(req: Request, res: Response) {
  const upload = uploads.get(req.params.uploadId);
  if (upload?.ownerId === ownerId(req)) return upload;
  res.status(404).json({ error: 'This board upload has expired or could not be found.' });
}

function removeArchive(filename: string) {
  return rm(filename, { force: true }).catch(error => console.error('Could not remove board upload:', error));
}

function refreshExpiry(id: string, upload: Upload) {
  clearTimeout(upload.expiry);
  upload.expiry = setTimeout(() => {
    if (upload.writing) {
      refreshExpiry(id, upload);
      return;
    }
    uploads.delete(id);
    void removeArchive(upload.filename).finally(upload.release);
  }, idleTimeoutMs).unref();
}

router.post('/', async (req, res, next) => {
  const size: unknown = req.body?.size;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) {
    return res.status(400).json({ error: 'Choose a non-empty board backup ZIP.' });
  }
  if (size > MAX_BACKUP_BYTES) {
    return res.status(413).json({ error: 'The ZIP exceeds the board backup size limit.' });
  }
  try {
    await prepareBoardUploadDirectory();
    const owner = ownerId(req);
    const completed = [...uploads].filter(([, upload]) =>
      upload.result.status === 'complete' || upload.result.status === 'failed');
    const oldest = completed.filter(([, upload]) => upload.ownerId === owner);
    for (const [id, upload] of oldest.slice(0, Math.max(0, oldest.length - 23))) {
      clearTimeout(upload.expiry);
      uploads.delete(id);
    }
    for (const [id, upload] of completed.slice(0, Math.max(0, completed.length - 499))) {
      clearTimeout(upload.expiry);
      uploads.delete(id);
    }
    const release = await reserveTransfer(owner, backupReservationBytes(size), boardUploadDirectory);
    if (!release) return res.status(429).json({ error: 'Upload capacity exceeded. Try again after another transfer finishes.' });
    const id = randomUUID();
    const filename = path.join(boardUploadDirectory, id);
    try { await writeFile(filename, '', { flag: 'wx', mode: 0o600 }); }
    catch (error) { release(); throw error; }
    const upload: Upload = {
      ownerId: owner, filename, size, nextChunk: 0, writing: false, release, result: { status: 'uploading' },
    };
    uploads.set(id, upload);
    refreshExpiry(id, upload);
    res.status(201).json({ id });
  } catch (error) {
    next(error);
  }
});

const readChunk = raw({ type: 'application/octet-stream', limit: BACKUP_CHUNK_BYTES, inflate: false });

router.put('/:uploadId/chunks/:index', (req, res, next) => {
  const upload = findUpload(req, res);
  if (!upload) return;
  const index = Number(req.params.index);
  const offset = index * BACKUP_CHUNK_BYTES;
  if (!Number.isSafeInteger(index) || index < 0 || offset >= upload.size) {
    return res.status(400).json({ error: 'Invalid ZIP chunk index.' });
  }
  if (index < upload.nextChunk) return res.sendStatus(204);
  if (index !== upload.nextChunk || upload.writing || upload.result.status !== 'uploading') {
    return res.status(409).json({ error: 'This ZIP chunk is out of order or already uploading.' });
  }
  upload.writing = true;
  const timeout = setTimeout(() => req.destroy(), CHUNK_REQUEST_TIMEOUT_MS).unref();
  readChunk(req, res, async error => {
    clearTimeout(timeout);
    try {
      if (error?.status === 413) return res.status(413).json({ error: 'The ZIP chunk exceeds the upload limit.' });
      if (error) return next(error);
      const length = Math.min(BACKUP_CHUNK_BYTES, upload.size - offset);
      if (!Buffer.isBuffer(req.body) || req.body.length !== length) {
        return res.status(400).json({ error: 'The ZIP chunk has an incorrect length.' });
      }
      // Rewrite the same offset after a failed write, keeping earlier chunks intact.
      await pipeline([req.body], createWriteStream(upload.filename, { flags: 'r+', start: offset }));
      upload.nextChunk += 1;
      res.sendStatus(204);
    } catch (error) {
      console.error('Could not write board upload chunk:', error);
      if (!res.headersSent && !res.destroyed) {
        res.status(500).json({ error: 'Could not save this ZIP chunk.' });
      }
    } finally {
      upload.writing = false;
      refreshExpiry(req.params.uploadId, upload);
    }
  });
});

async function finishImport(id: string, upload: Upload) {
  let result: ImportStatus;
  try {
    const board = await importBoardBackup(upload.filename, upload.ownerId);
    result = { status: 'complete', boardId: board.id };
  } catch (error) {
    if (!(error instanceof BoardBackupError)) console.error('Could not import uploaded board:', error);
    result = {
      status: 'failed',
      error: error instanceof BoardBackupError ? error.message : 'Could not import this board backup ZIP.',
    };
  }
  await removeArchive(upload.filename);
  upload.release();
  upload.result = result;
  refreshExpiry(id, upload);
}

router.post('/:uploadId/finish', (req, res) => {
  const upload = findUpload(req, res);
  if (!upload) return;
  if (upload.result.status === 'uploading') {
    if (upload.writing || upload.nextChunk !== Math.ceil(upload.size / BACKUP_CHUNK_BYTES)) {
      return res.status(409).json({ error: 'The ZIP upload is incomplete.' });
    }
    clearTimeout(upload.expiry);
    upload.result = { status: 'importing' };
    void finishImport(req.params.uploadId, upload);
  }
  res.status(upload.result.status === 'importing' ? 202 : 200).json(upload.result);
});

router.get('/:uploadId', (req, res) => {
  const upload = findUpload(req, res);
  if (upload) res.json(upload.result);
});

export default router;
