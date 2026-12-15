import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';

const cookieName = 'jeopardy-media-session';
const signingKey = randomBytes(32);
const lifetimeMs = 12 * 60 * 60_000;

function signature(expiry: string, passcode: string) {
  return createHmac('sha256', signingKey).update(expiry).update('\0').update(passcode).digest('base64url');
}

export function setMediaSession(req: Request, res: Response) {
  const { HOST_PASSCODE, PROXY_AUTH_TOKEN } = process.env;
  if (!HOST_PASSCODE || PROXY_AUTH_TOKEN) return;
  const expiry = String(Date.now() + lifetimeMs);
  res.cookie(cookieName, `${expiry}.${signature(expiry, HOST_PASSCODE)}`, {
    path: '/media/', httpOnly: true, sameSite: 'strict', maxAge: lifetimeMs,
    secure: req.secure || req.get('X-Forwarded-Proto') === 'https',
  });
}

export function hasMediaSession(req: Request): boolean {
  const { HOST_PASSCODE, PROXY_AUTH_TOKEN } = process.env;
  if (!HOST_PASSCODE || PROXY_AUTH_TOKEN) return false;
  const cookie = req.headers.cookie?.split(';').map(value => value.trim())
    .find(value => value.startsWith(`${cookieName}=`));
  const match = cookie?.slice(cookieName.length + 1).match(/^(\d{13})\.([\w-]{43})$/);
  return !!match && Number(match[1]) > Date.now() &&
    timingSafeEqual(Buffer.from(match[2]), Buffer.from(signature(match[1], HOST_PASSCODE)));
}
