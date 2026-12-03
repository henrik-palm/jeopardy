import { Router } from 'express';
import * as storage from '../storage/boardStorage.js';
import { requireHostPasscode } from '../middleware/requireHostPasscode.js';
import { getHostUser, ownsBoard } from '../middleware/adminAuth.js';

const router = Router();
router.use(requireHostPasscode);
router.get('/', async (req, res, next) => {
  try { res.json(await storage.listBoards(getHostUser(req.headers, req.header('X-Host-Passcode'))!.id)); }
  catch (error) { next(error); }
});
router.post('/', async (req, res, next) => {
  try {
    const user = getHostUser(req.headers, req.header('X-Host-Passcode'))!;
    res.status(201).json(await storage.createBoard(req.body, user.id));
  } catch (error) { next(error); }
});
router.use('/:id', async (req, res, next) => {
  try {
    const board = await storage.getBoard(req.params.id);
    const user = getHostUser(req.headers, req.header('X-Host-Passcode'))!;
    if (!board || !ownsBoard(board, user)) return res.status(404).json({ error: 'Board not found' });
    res.locals.board = board;
    next();
  } catch (error) { next(error); }
});
router.get('/:id', (_req, res) => res.json(res.locals.board));
router.put('/:id', async (req, res, next) => {
  try { res.json(await storage.updateBoard(req.params.id, req.body)); }
  catch (error) { next(error); }
});
router.delete('/:id', async (req, res, next) => {
  try {
    if (!await storage.deleteBoard(req.params.id)) return res.status(404).json({ error: 'Board not found' });
    res.status(204).send();
  } catch (error) { next(error); }
});
export default router;
