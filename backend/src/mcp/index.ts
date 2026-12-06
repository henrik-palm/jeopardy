import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createJeopardyMcpServer } from './server.js';

async function main() {
  const url = new URL(process.env.JEOPARDY_BACKEND_URL ?? 'http://127.0.0.1:3001');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Set JEOPARDY_BACKEND_URL to an HTTP(S) origin, such as http://127.0.0.1:3001.');
  }

  const passcode = process.env.HOST_PASSCODE;
  const cookie = process.env.JEOPARDY_SSO_COOKIE;
  if (passcode && cookie) throw new Error('Set HOST_PASSCODE for standalone mode or JEOPARDY_SSO_COOKIE for SSO mode.');
  if (cookie && url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Use an HTTPS admin origin for SSO.');
  }

  const authHeaders: Record<string, string> = {};
  if (passcode) authHeaders['X-Host-Passcode'] = passcode;
  if (cookie) authHeaders.Cookie = cookie;
  const server = createJeopardyMcpServer({
    origin: url.origin,
    authHeaders,
    allowSharing: Boolean(cookie),
    fileDirectory: process.env.JEOPARDY_MCP_FILE_DIR,
  });
  await server.connect(new StdioServerTransport());
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Could not start the Jeopardy MCP server.');
  process.exitCode = 1;
});
