import fs from 'node:fs/promises';
import path from 'node:path';
import { LOCAL_OWNER } from '../middleware/adminAuth.js';

const dataDir = process.env.DATA_DIR ?? './data';
const gib = 1024 ** 3;
let pending: Promise<unknown> = Promise.resolve();

export class MediaQuotaError extends Error {
  constructor() {
    super('Uploaded media storage quota exceeded. Remove unused media and try again.');
  }
}

// Serialize the quota check and publication across media uploads and backup imports.
export function publishWithinMediaQuota<T>(ownerId: string, newBytes: number, publish: () => Promise<T>): Promise<T> {
  const operation = pending.then(async () => {
    const mediaDir = path.join(dataDir, 'media');
    const entries = await fs.readdir(mediaDir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });

    let total = newBytes;
    let owned = newBytes;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const filename = path.join(mediaDir, entry.name);
      const size = await fs.stat(filename).then(file => file.size, (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return 0;
        throw error;
      });
      if (!size) continue;
      const metadata = path.join(dataDir, 'media-owners', `${entry.name}.json`);
      const owner = await fs.readFile(metadata, 'utf8').then(json => JSON.parse(json).ownerId, (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return LOCAL_OWNER;
        throw error;
      });
      total += size;
      if (owner === ownerId) owned += size;
      if (total > 32 * gib || owned > 8 * gib) throw new MediaQuotaError();
    }
    return publish();
  });
  pending = operation.catch(() => {});
  return operation;
}
