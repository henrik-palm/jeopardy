import type { IncomingHttpHeaders } from 'http';

// Proxy mode accepts only the secret added after SSO. A passcode cannot bypass SSO.
export function isAdmin(headers: IncomingHttpHeaders, passcode?: unknown): boolean {
  const proxyToken = process.env.PROXY_AUTH_TOKEN;
  if (proxyToken) return headers['x-jeopardy-admin'] === proxyToken;
  const expected = process.env.HOST_PASSCODE;
  return expected ? passcode === expected : process.env.NODE_ENV !== 'production';
}

if (process.env.NODE_ENV === 'production' && !process.env.HOST_PASSCODE && !process.env.PROXY_AUTH_TOKEN) {
  throw new Error('Set HOST_PASSCODE or PROXY_AUTH_TOKEN in production');
}
