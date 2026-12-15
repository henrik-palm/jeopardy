import { Router } from 'express';
import multer from 'multer';
import { rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import * as storage from '../storage/boardStorage.js';
import { BoardBackupError, exportBoardBackup, importBoardBackup, MAX_BACKUP_BYTES } from '../storage/boardBackup.js';
import { requireHostPasscode } from '../middleware/requireHostPasscode.js';
import { canAccessBoard, getHostUser, ownsBoard, type HostUser } from '../middleware/adminAuth.js';
import type { Board, EditableBoard } from '../shared/types.js';
import { backupReservationBytes, reserveTransfer, STREAM_REQUEST_TIMEOUT_MS } from '../storage/transferLimits.js';
import { boardUploadDirectory, prepareBoardUploadDirectory } from '../storage/boardUploadDirectory.js';
import boardImportsRouter from './boardImports.js';

function forEditor(board: Board, user: HostUser): EditableBoard {
  const isOwner = ownsBoard(board, user.id);
  return { ...board, ownerId: isOwner ? board.ownerId : undefined, isOwner, canShare: isOwner && user.sso };
}

const router = Router();
router.use(requireHostPasscode);
router.use('/import/uploads', boardImportsRouter);
const uploadBackup = multer({
  storage: multer.diskStorage({ destination: (_req, _file, cb) => cb(null, boardUploadDirectory) }),
  limits: { fileSize: MAX_BACKUP_BYTES, files: 1, fields: 0 },
}).single('file');
router.get('/', async (req, res, next) => {
  try { res.json(await storage.listBoards(getHostUser(req.headers, req.header('X-Host-Passcode'))!.id)); }
  catch (error) { next(error); }
});
router.post('/', async (req, res, next) => {
  try {
    const user = getHostUser(req.headers, req.header('X-Host-Passcode'))!;
    res.status(201).json(forEditor(await storage.createBoard(req.body, user.id), user));
  } catch (error) { next(error); }
});
router.get('/:id/backup', async (req, res, next) => {
  try {
    const board = await storage.getBoard(req.params.id);
    const user = getHostUser(req.headers, req.header('X-Host-Passcode'))!;
    if (!board || !canAccessBoard(board, user.id)) return res.status(404).json({ error: 'Board not found' });
    const backup = await exportBoardBackup(board, user.id);
    res.attachment(`${board.name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').trim() || 'Board'}.zip`);
    res.set('Cache-Control', 'no-store');
    await pipeline(backup, res);
  } catch (error) {
    if (error instanceof BoardBackupError) return res.status(422).json({ error: error.message });
    next(error);
  }
});

router.post('/import', (req, res, next) => {
  const ownerId = getHostUser(req.headers, req.header('X-Host-Passcode'))!.id;
  void prepareBoardUploadDirectory()
    .then(() => reserveTransfer(ownerId, backupReservationBytes(), boardUploadDirectory))
    .then(release => {
      if (!release) return res.status(429).json({ error: 'Upload capacity exceeded. Try again after another transfer finishes.' });
      if (req.destroyed) { release(); return; }
      const timeout = setTimeout(() => req.destroy(), STREAM_REQUEST_TIMEOUT_MS).unref();
      req.once('close', () => { clearTimeout(timeout); if (!req.complete) release(); });
      uploadBackup(req, res, async error => {
        clearTimeout(timeout);
        try {
          if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
            return res.status(413).json({ error: 'The ZIP exceeds the board backup size limit.' });
          }
          if (error) return next(error);
          if (!req.file) return res.status(400).json({ error: 'Choose a board backup ZIP to import.' });
          const uploaded = req.file.path;
          const board = await importBoardBackup(uploaded, ownerId).finally(() =>
            rm(uploaded, { force: true }).catch(error => console.error('Could not remove uploaded backup:', error)));
          res.status(201).json(forEditor(board, getHostUser(req.headers, req.header('X-Host-Passcode'))!));
        } catch (error) {
          const message = error instanceof BoardBackupError ? error.message : 'Could not import this board backup ZIP.';
          res.status(400).json({ error: message });
        } finally {
          release();
        }
      });
    }).catch(next);
});

router.get('/:id', async (req, res, next) => {
  try {
    const board = await storage.getBoard(req.params.id);
    const user = getHostUser(req.headers, req.header('X-Host-Passcode'))!;
    if (!board || !canAccessBoard(board, user.id)) return res.status(404).json({ error: 'Board not found' });
    res.json(forEditor(board, user));
  } catch (error) { next(error); }
});
router.put('/:id', async (req, res, next) => {
  try {
    const user = getHostUser(req.headers, req.header('X-Host-Passcode'))!;
    const board = await storage.updateBoard(req.params.id, req.body, user.id, req.header('X-Board-Version'));
    if (!board) return res.status(404).json({ error: 'Board not found' });
    if (board === 'conflict') return res.status(409).json({ error: 'This board has changed since you opened it.' });
    res.json(forEditor(board, user));
  } catch (error) { next(error); }
});
router.patch('/:id/sharing', async (req, res, next) => {
  try {
    const user = getHostUser(req.headers, req.header('X-Host-Passcode'))!;
    const { shared } = req.body ?? {};
    if (typeof shared !== 'boolean') return res.status(400).json({ error: 'Expected a boolean sharing setting' });
    const board = await storage.setBoardSharing(req.params.id, user.id, shared);
    if (!board) return res.status(404).json({ error: 'Board not found' });
    res.json({ shared: board.shared });
  } catch (error) { next(error); }
});
router.delete('/:id', async (req, res, next) => {
  try {
    const user = getHostUser(req.headers, req.header('X-Host-Passcode'))!;
    if (!await storage.deleteBoard(req.params.id, user.id)) return res.status(404).json({ error: 'Board not found' });
    res.status(204).send();
  } catch (error) { next(error); }
});
export default router;
