import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { getHostUser, LOCAL_OWNER } from '../middleware/adminAuth.js';
import { hasMediaSession } from '../middleware/mediaSession.js';
import { CONTENT_TYPE_BY_EXT } from '../mediaTypes.js';
import { canReadUploadedMedia, uploadedMediaPath } from '../storage/mediaAccess.js';

const mediaDirectory = path.resolve(process.env.DATA_DIR ?? './data', 'media');
const requireMediaHost: RequestHandler = (req, res, next) => {
  const owner = getHostUser(req.headers, req.get('X-Host-Passcode'))?.id ?? (hasMediaSession(req) ? LOCAL_OWNER : undefined);
  res.set('Cache-Control', 'private, no-store');
  if (!owner) {
    res.sendStatus(404);
    return;
  }
  res.locals.mediaHost = owner;
  next();
};

const mediaReadLimit = rateLimit({
  windowMs: 60_000,
  // Board preloads and video seeks can issue many requests in a short burst.
  limit: 600,
  keyGenerator: (_req, res) => res.locals.mediaHost,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});

export const serveMedia = Router();
serveMedia.get('/:filename', requireMediaHost, mediaReadLimit, async (req, res, next) => {
  const { filename } = req.params;
  try {
    const filePath = uploadedMediaPath(mediaDirectory, filename);
    if (!filePath || !await canReadUploadedMedia(filename, res.locals.mediaHost)) return res.sendStatus(404);
    const file = await lstat(filePath);
    if (!file.isFile()) return res.sendStatus(404);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Type', CONTENT_TYPE_BY_EXT[path.extname(filename).toLowerCase()]);
    res.sendFile(filePath, { cacheControl: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return res.sendStatus(404);
    next(error);
  }
});
