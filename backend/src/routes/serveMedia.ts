import { Router } from 'express';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { getHostUser, LOCAL_OWNER } from '../middleware/adminAuth.js';
import { hasMediaSession } from '../middleware/mediaSession.js';
import { CONTENT_TYPE_BY_EXT } from '../mediaTypes.js';
import { canReadUploadedMedia } from '../storage/mediaAccess.js';

const mediaDirectory = path.resolve(process.env.DATA_DIR ?? './data', 'media');
export const serveMedia = Router();
serveMedia.get('/:filename', async (req, res, next) => {
  const owner = getHostUser(req.headers, req.get('X-Host-Passcode'))?.id ?? (hasMediaSession(req) ? LOCAL_OWNER : undefined);
  const { filename } = req.params;
  res.set('Cache-Control', 'private, no-store');
  try {
    if (!owner || !await canReadUploadedMedia(filename, owner)) return res.sendStatus(404);
    const file = await lstat(path.join(mediaDirectory, filename));
    if (!file.isFile()) return res.sendStatus(404);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Type', CONTENT_TYPE_BY_EXT[path.extname(filename).toLowerCase()]);
    res.sendFile(filename, { root: mediaDirectory, cacheControl: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return res.sendStatus(404);
    next(error);
  }
});
