// Only HTTP(S) origins are valid player-facing base URLs.
export function normalizeJoinBaseUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Enter a valid HTTP or HTTPS base URL.');
  const trimmed = value.trim();
  if (!trimmed) return '';
  const url = new URL(trimmed.includes('://') ? trimmed : `http://${trimmed}`);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use a base URL such as http://192.168.1.10:5173, without a path.');
  }
  return url.origin;
}

export function playerJoinUrl(roomCode: string, baseUrl: string): string {
  return `${baseUrl}/buzz/${encodeURIComponent(roomCode)}`;
}
