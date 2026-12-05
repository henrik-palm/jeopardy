import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs/promises';
import { randomUUID as uuidv4 } from 'crypto';
import { EXT_BY_MIME, MAX_MEDIA_BYTES } from '../mediaTypes.js';
import { getHostUser, LOCAL_OWNER } from '../middleware/adminAuth.js';
import { requireHostPasscode } from '../middleware/requireHostPasscode.js';

const DATA_DIR = process.env.DATA_DIR ?? './data';
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const OWNERS_DIR = path.join(DATA_DIR, 'media-owners');

const storage = multer.diskStorage({
  destination: async (_req, _file, cb) => {
    await fs.mkdir(MEDIA_DIR, { recursive: true });
    cb(null, MEDIA_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = EXT_BY_MIME[file.mimetype];
    if (!ext) {
      cb(new Error(`File type ${file.mimetype} not allowed`), '');
      return;
    }
    cb(null, `${uuidv4()}${ext}`);
  },
});

const ALLOWED_TYPES = new Set(Object.keys(EXT_BY_MIME));

const upload = multer({
  storage,
  limits: { fileSize: MAX_MEDIA_BYTES },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_TYPES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`File type ${file.mimetype} not allowed`));
    }
  },
});

const router = Router();

router.post('/upload', requireHostPasscode, upload.single('file'), async (req, res, next) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  try {
    await fs.mkdir(OWNERS_DIR, { recursive: true });
    await fs.writeFile(path.join(OWNERS_DIR, `${req.file.filename}.json`), JSON.stringify({
      ownerId: getHostUser(req.headers, req.header('X-Host-Passcode'))!.id,
    }));
  } catch (error) {
    await fs.unlink(req.file.path).catch(() => {});
    return next(error);
  }
  const mediaType = req.file.mimetype.startsWith('audio/') ? 'audio'
    : req.file.mimetype.startsWith('video/') ? 'video' : 'image';
  res.json({
    filename: req.file.filename,
    url: `/media/${req.file.filename}`,
    mediaType,
  });
});

router.delete('/:filename', requireHostPasscode, async (req, res) => {
  const filename = path.basename(req.params.filename); // prevent path traversal
  try {
    const user = getHostUser(req.headers, req.header('X-Host-Passcode'))!;
    const ownerFile = path.join(OWNERS_DIR, `${filename}.json`);
    const owner = await fs.readFile(ownerFile, 'utf8').then(text => JSON.parse(text).ownerId)
      .catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return LOCAL_OWNER; throw error; });
    if (owner !== user.id) return res.status(404).json({ error: 'File not found' });
    await fs.unlink(path.join(MEDIA_DIR, filename));
    await fs.unlink(ownerFile).catch(() => {});
    res.status(204).send();
  } catch {
    res.status(404).json({ error: 'File not found' });
  }
});

export default router;
