import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { LOCAL_OWNER, type HostUser } from '../middleware/adminAuth.js';

interface Claim { ownerId: string; complete: boolean }
const pending = new Map<string, Promise<void>>();

async function files(dir: string): Promise<string[]> {
  return fs.readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
}

async function writeAtomic(file: string, value: unknown, reserve = false) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(value, null, 2));
    // Publishing a complete file with link prevents a competing login from
    // overwriting the first owner, including after a process interruption.
    if (reserve) await fs.link(temp, file);
    else await fs.rename(temp, file);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

async function claimLegacy(dataDir: string, firstOwnerId: string) {
  await fs.mkdir(dataDir, { recursive: true });
  const marker = path.join(dataDir, 'legacy-ownership.json');
  let claim: Claim;
  try {
    claim = JSON.parse(await fs.readFile(marker, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    try { await writeAtomic(marker, { ownerId: firstOwnerId, complete: false }, true); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    claim = JSON.parse(await fs.readFile(marker, 'utf8'));
  }
  if (typeof claim.ownerId !== 'string' || !claim.ownerId || typeof claim.complete !== 'boolean') {
    throw new Error('Invalid legacy ownership marker');
  }
  if (claim.complete) return;

  async function assign(file: string, allowMissing = false) {
    let data: Record<string, unknown>;
    try { data = JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) {
      if (!allowMissing || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      data = {};
    }
    if (data.ownerId && data.ownerId !== LOCAL_OWNER) return;
    await writeAtomic(file, { ...data, ownerId: claim.ownerId });
  }

  const boards = path.join(dataDir, 'boards');
  for (const file of await files(boards)) {
    if (file.endsWith('.json')) await assign(path.join(boards, file));
  }
  const owners = path.join(dataDir, 'media-owners');
  await fs.mkdir(owners, { recursive: true });
  for (const file of await files(path.join(dataDir, 'media'))) {
    await assign(path.join(owners, `${file}.json`), true);
  }
  await writeAtomic(marker, { ...claim, complete: true });
}

// Every protected entry point waits for the same migration. Only authenticated
// SSO hosts can reserve ownership; standalone and anonymous requests do nothing.
export async function ensureLegacyOwnership(user: HostUser, dataDir = process.env.DATA_DIR ?? './data') {
  if (!user.sso) return;
  const dir = path.resolve(dataDir);
  let work = pending.get(dir);
  if (!work) {
    work = claimLegacy(dir, user.id);
    pending.set(dir, work);
    // Keep successful work cached. Failures retry against the persisted first
    // owner, so another user's login can never steal a partially migrated set.
    void work.catch(() => { pending.delete(dir); });
  }
  await work;
}
