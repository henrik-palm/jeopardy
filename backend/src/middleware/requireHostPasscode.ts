import type { NextFunction, Request, Response } from 'express';

import { setMediaSession } from './mediaSession.js';
import { getHostUser } from './adminAuth.js';
import { ensureLegacyOwnership } from '../storage/legacyOwnership.js';

export async function requireHostPasscode(req: Request, res: Response, next: NextFunction) {
  const user = getHostUser(req.headers, req.header('X-Host-Passcode'));
  if (!user) {
    res.status(401).json({ error: 'Host authentication required', authMode: process.env.PROXY_AUTH_TOKEN ? 'sso' : 'passcode' });
    return;
  }
  try {
    await ensureLegacyOwnership(user);
    if (!user.sso) setMediaSession(req, res);
    next();
  } catch (error) { next(error); }
}
