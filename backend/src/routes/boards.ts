import { Router } from 'express';
import multer from 'multer';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import * as storage from '../storage/boardStorage.js';
import { BoardBackupError, exportBoardBackup, importBoardBackup, MAX_BACKUP_BYTES } from '../storage/boardBackup.js';
import { requireHostPasscode } from '../middleware/requireHostPasscode.js';

const router = Router();
const uploadBackup = multer({
  dest: tmpdir(),
  limits: { fileSize: MAX_BACKUP_BYTES, files: 1, fields: 0 },
}).single('file');

router.get('/', async (_req, res) => {
  const boards = await storage.listBoards();
  res.json(boards);
});

router.get('/:id', async (req, res) => {
  const board = await storage.getBoard(req.params.id);
  if (!board) return res.status(404).json({ error: 'Board not found' });
  res.json(board);
});

router.get('/:id/backup', requireHostPasscode, async (req, res, next) => {
  try {
    const board = await storage.getBoard(req.params.id);
    if (!board) return res.status(404).json({ error: 'Board not found' });
    const backup = await exportBoardBackup(board);
    res.attachment(`${board.name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').trim() || 'Board'}.zip`);
    res.set('Cache-Control', 'no-store');
    await pipeline(backup, res);
  } catch (error) {
    if (error instanceof BoardBackupError) return res.status(422).json({ error: error.message });
    next(error);
  }
});

router.post('/import', requireHostPasscode, (req, res, next) => {
  uploadBackup(req, res, async error => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'The ZIP exceeds the board backup size limit.' });
    }
    if (error) return next(error);
    if (!req.file) return res.status(400).json({ error: 'Choose a board backup ZIP to import.' });
    try {
      const board = await importBoardBackup(req.file.path);
      res.status(201).json(board);
    } catch (error) {
      const message = error instanceof BoardBackupError ? error.message : 'Could not import this board backup ZIP.';
      res.status(400).json({ error: message });
    } finally {
      await rm(req.file.path, { force: true }).catch(error => console.error('Could not remove uploaded backup:', error));
    }
  });
});

router.post('/', requireHostPasscode, async (req, res) => {
  const board = await storage.createBoard(req.body);
  res.status(201).json(board);
});

router.put('/:id', requireHostPasscode, async (req, res) => {
  const board = await storage.updateBoard(req.params.id, req.body);
  if (!board) return res.status(404).json({ error: 'Board not found' });
  res.json(board);
});

router.delete('/:id', requireHostPasscode, async (req, res) => {
  const ok = await storage.deleteBoard(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Board not found' });
  res.status(204).send();
});

export default router;
