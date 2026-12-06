import { createHash, webcrypto } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express from 'express';
import { LOCAL_OWNER, ssoOwnerId } from '../middleware/adminAuth.js';
import { MAX_BOARD_JSON_BYTES } from '../shared/limits.js';
import { createJeopardyMcpServer } from './server.js';
import { httpMcpAuth, MCP_METADATA_PATH, MCP_PATH, secureUrl } from './httpAuth.js';

export function httpMcpRouter(getBackendOrigin: () => string, env = process.env) {
  const router = express.Router();
  if (!env.JEOPARDY_MCP_URL) {
    router.all([MCP_PATH, MCP_METADATA_PATH], (_req, res) => { res.sendStatus(404); });
    return router;
  }

  const resource = secureUrl(env.JEOPARDY_MCP_URL, 'JEOPARDY_MCP_URL');
  if (resource.pathname !== MCP_PATH || resource.search) throw new Error('JEOPARDY_MCP_URL must end in /mcp.');
  const auth = httpMcpAuth(resource, env);
  const transferRoot = env.JEOPARDY_MCP_HTTP_FILE_DIR;
  if (transferRoot && !path.isAbsolute(transferRoot)) throw new Error('JEOPARDY_MCP_HTTP_FILE_DIR must be an absolute path.');
  // Node 18 has native Web Crypto without exposing it globally by default.
  if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

  router.use([MCP_PATH, MCP_METADATA_PATH], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('Origin');
    if (req.get('Host')?.toLowerCase() !== resource.host || (origin !== undefined && origin !== resource.origin)) {
      res.sendStatus(403);
      return;
    }
    next();
  });

  router.get(MCP_METADATA_PATH, (_req, res) => {
    if (!auth.issuer) return res.sendStatus(404);
    return res.json({
      resource: resource.href,
      authorization_servers: [auth.issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: [auth.scope],
    });
  });

  router.all(MCP_PATH, auth.authenticate);
  router.post(MCP_PATH, express.json({ limit: MAX_BOARD_JSON_BYTES }), async (req, res, next) => {
    const subject = req.auth?.clientId ?? '';
    const ownerId = auth.issuer ? ssoOwnerId(auth.issuer, subject) : LOCAL_OWNER;
    const server = createJeopardyMcpServer({
      origin: getBackendOrigin(),
      authHeaders: auth.headers(subject),
      allowSharing: Boolean(auth.issuer),
      fileDirectory: async () => {
        if (!transferRoot) throw new Error('Set JEOPARDY_MCP_HTTP_FILE_DIR to use files over HTTP MCP.');
        await mkdir(transferRoot, { recursive: true, mode: 0o700 });
        const directory = path.join(await realpath(transferRoot), createHash('sha256').update(ownerId).digest('hex'));
        await mkdir(directory, { recursive: true, mode: 0o700 });
        if (await realpath(directory) !== directory) throw new Error('Invalid MCP file transfer directory.');
        return directory;
      },
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once('close', () => { void server.close().catch(error => console.error('MCP close failed:', error)); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      next(error);
    }
  });
  router.all(MCP_PATH, (_req, res) => { res.set('Allow', 'POST').sendStatus(405); });
  return router;
}
