import type { IncomingHttpHeaders } from 'http';
import type { Board } from '../shared/types.js';

export interface HostUser { id: string; name: string; email?: string; sso: boolean }
export const LOCAL_OWNER = 'local';
export const ssoOwnerId = (issuer: string, subject: string) => JSON.stringify([issuer, subject]);

// Identity headers are trusted only alongside the server-side proxy proof.
export function getHostUser(headers: IncomingHttpHeaders, passcode?: unknown): HostUser | null {
  const proxyToken = process.env.PROXY_AUTH_TOKEN;
  if (proxyToken) {
    if (headers['x-jeopardy-admin'] !== proxyToken) return null;
    const subject = headers['x-auth-request-user'];
    const issuer = process.env.SSO_ISSUER;
    if (!issuer || typeof subject !== 'string' || !subject.trim()) return null;
    const email = headers['x-auth-request-email'];
    const name = headers['x-auth-request-preferred-username'];
    return { id: ssoOwnerId(issuer, subject), sso: true,
      name: typeof name === 'string' && name ? name : subject,
      ...(typeof email === 'string' ? { email } : {}) };
  }
  const expected = process.env.HOST_PASSCODE;
  if (expected ? passcode !== expected : process.env.NODE_ENV === 'production') return null;
  return { id: LOCAL_OWNER, name: 'Local host', sso: false };
}

export function isAdmin(headers: IncomingHttpHeaders, passcode?: unknown): boolean {
  return getHostUser(headers, passcode) !== null;
}

export function ownsBoard(board: Board, userId: string): boolean {
  return (board.ownerId ?? LOCAL_OWNER) === userId;
}

export function canAccessBoard(board: Board, userId: string): boolean {
  return ownsBoard(board, userId) ||
    (userId !== LOCAL_OWNER && !!board.ownerId && board.ownerId !== LOCAL_OWNER && board.shared === true);
}

if (process.env.NODE_ENV === 'production' && !process.env.HOST_PASSCODE && !process.env.PROXY_AUTH_TOKEN) {
  throw new Error('Set HOST_PASSCODE or PROXY_AUTH_TOKEN in production');
}
if (process.env.NODE_ENV === 'production' && process.env.PROXY_AUTH_TOKEN && !process.env.SSO_ISSUER) {
  throw new Error('Set SSO_ISSUER to the identity provider issuer URL');
}
