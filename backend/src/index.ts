import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import path from 'path';
import { existsSync } from 'fs';
import { networkInterfaces } from 'os';
import { fileURLToPath } from 'url';
import { getHostUser } from './middleware/adminAuth.js';
import { listOwnedSessions } from './socket/gameManager.js';
import { requireHostPasscode } from './middleware/requireHostPasscode.js';
import boardsRouter from './routes/boards.js';
import { prepareBoardUploadDirectory } from './storage/boardUploadDirectory.js';
import mediaRouter, { prepareMediaUploadDirectory } from './routes/media.js';
import { applySocketLimits } from './socket/socketLimits.js';
import { registerSocketHandlers } from './socket/socketHandler.js';
import { serveMedia } from './routes/serveMedia.js';
import { httpMcpRouter } from './mcp/http.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3001);
const listenAddress = process.argv.includes('--loopback') ? '127.0.0.1' : '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR ?? './data';

const app = express();
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  next();
});
const httpServer = createServer(app);
void prepareBoardUploadDirectory().catch(error => console.error('Could not prepare board upload directory:', error));

void prepareMediaUploadDirectory().catch(error => console.error('Could not prepare media upload directory:', error));

const io = new Server(httpServer, {
  maxHttpBufferSize: 16 * 1024,
  cors: { origin: '*', methods: ['GET', 'POST'] },
  // An authenticated browser must not lend its SSO cookie to another site's socket.
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    if (process.env.PROXY_AUTH_TOKEN && origin) {
      try {
        if (new URL(origin).host !== req.headers.host) return callback('Invalid origin', false);
      } catch { return callback('Invalid origin', false); }
    }
    callback(null, true);
  },
});

app.use(httpMcpRouter(() => {
  const address = httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Jeopardy is not listening on a TCP port.');
  return `http://127.0.0.1:${address.port}`;
}));
app.use(cors());
app.use(express.json({ limit: '10mb' }));

app.use('/media', serveMedia);

app.get('/api/host-auth', requireHostPasscode, (req, res) => {
  const user = getHostUser(req.headers, req.header('X-Host-Passcode'))!;
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, user, games: listOwnedSessions(user.id) });
});

// API routes
app.use('/api/boards', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); }, boardsRouter);
app.use('/api/media', mediaRouter);

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: Error, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent || res.destroyed) return next(err);
  res.status(400).json({ error: err.message });
});

applySocketLimits(io);
registerSocketHandlers(io);

// Serve built React frontend in production (after `npm run build`)
const publicPath = path.resolve(__dirname, '../public');
if (existsSync(publicPath)) {
  app.use((_req, res, next) => {
    res.set('Content-Security-Policy', [
      "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'",
      "script-src 'self'", "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https: http:", "media-src 'self' data: blob: https: http:",
      "frame-src https://www.youtube.com", "form-action 'self'",
    ].join('; '));
    next();
  });
  app.use(express.static(publicPath));
  // SPA fallback — any non-API route returns index.html
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/media') || req.path.startsWith('/socket.io')) {
      return next();
    }
    res.sendFile(path.join(publicPath, 'index.html'));
  });
}

httpServer.listen(PORT, listenAddress, () => {
  console.log(`\n>> Jeopardy server running`);
  console.log(`   Local:   http://localhost:${PORT}`);
  const nets = listenAddress === '0.0.0.0' ? networkInterfaces() : {};
  for (const ifaces of Object.values(nets)) {
    for (const iface of (ifaces ?? [])) {
      if (iface.family === 'IPv4' && !iface.internal) {
        console.log(`   Network: http://${iface.address}:${PORT}  <- share this on LAN`);
      }
    }
  }
  console.log(`   Data:    ${path.resolve(DATA_DIR)}\n`);
});
