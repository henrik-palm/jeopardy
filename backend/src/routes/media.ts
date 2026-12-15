import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs/promises';
import { randomUUID as uuidv4 } from 'crypto';
import { EXT_BY_MIME, MAX_MEDIA_BYTES } from '../mediaTypes.js';
import { getHostUser, LOCAL_OWNER } from '../middleware/adminAuth.js';
import { MediaQuotaError, publishWithinMediaQuota } from '../storage/mediaQuota.js';
import { reserveTransfer, STREAM_REQUEST_TIMEOUT_MS } from '../storage/transferLimits.js';
import { requireHostPasscode } from '../middleware/requireHostPasscode.js';

const DATA_DIR = process.env.DATA_DIR ?? './data';
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const OWNERS_DIR = path.join(DATA_DIR, 'media-owners');
const STAGING_DIR = path.join(DATA_DIR, '.media-uploads');

let prepareStaging: Promise<void> | undefined;
export function prepareMediaUploadDirectory() {
  prepareStaging ??= (async () => {
    await fs.rm(STAGING_DIR, { recursive: true, force: true });
    await fs.mkdir(STAGING_DIR, { recursive: true, mode: 0o700 });
  })().catch(error => {
    prepareStaging = undefined;
    throw error;
  });
  return prepareStaging;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, STAGING_DIR),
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
  limits: { fileSize: MAX_MEDIA_BYTES, files: 1, fields: 0 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_TYPES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`File type ${file.mimetype} not allowed`));
    }
  },
});

const router = Router();

router.post('/upload', requireHostPasscode, (req, res, next) => {
  const owner = getHostUser(req.headers, req.header('X-Host-Passcode'))!.id;
  void prepareMediaUploadDirectory().then(async () => {
    await fs.mkdir(STAGING_DIR, { recursive: true, mode: 0o700 });
    const release = await reserveTransfer(owner, MAX_MEDIA_BYTES, STAGING_DIR);
    if (!release) return res.status(429).json({ error: 'Upload capacity exceeded. Try again after another transfer finishes.' });
    if (req.destroyed) { release(); return; }
    const timeout = setTimeout(() => req.destroy(), STREAM_REQUEST_TIMEOUT_MS).unref();
    res.once('close', () => { clearTimeout(timeout); release(); });
    upload.single('file')(req, res, error => { clearTimeout(timeout); next(error); });
  }).catch(next);
}, async (req, res, next) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const file = req.file;
  const ownerId = getHostUser(req.headers, req.header('X-Host-Passcode'))!.id;
  try {
    await publishWithinMediaQuota(ownerId, file.size, async () => {
      await fs.mkdir(MEDIA_DIR, { recursive: true });
      await fs.mkdir(OWNERS_DIR, { recursive: true });
      const ownerFile = path.join(OWNERS_DIR, `${file.filename}.json`);
      await fs.writeFile(ownerFile, JSON.stringify({ ownerId }), { flag: 'wx' });
      try { await fs.rename(file.path, path.join(MEDIA_DIR, file.filename)); }
      catch (error) { await fs.unlink(ownerFile).catch(() => {}); throw error; }
    });
  } catch (error) {
    await fs.unlink(file.path).catch(() => {});
    if (error instanceof MediaQuotaError) return res.status(507).json({ error: error.message });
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
