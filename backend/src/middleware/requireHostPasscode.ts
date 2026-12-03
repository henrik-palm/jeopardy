import type { NextFunction, Request, Response } from 'express';

import { isAdmin } from './adminAuth.js';

export function requireHostPasscode(req: Request, res: Response, next: NextFunction) {
  if (isAdmin(req.headers, req.header('X-Host-Passcode'))) return next();
  res.status(401).json({ error: 'Host authentication required', authMode: process.env.PROXY_AUTH_TOKEN ? 'sso' : 'passcode' });
}
