import { statfs } from 'node:fs/promises';
import { MAX_BACKUP_BYTES, MAX_BACKUP_CONTENT_BYTES } from '../shared/limits.js';

const MAX_TRANSFERS_PER_OWNER = 4;
const MAX_TRANSFERS = 24;
const MAX_RESERVED_PER_OWNER = 6 * 1024 ** 3;
const MAX_RESERVED = 12 * 1024 ** 3;
const MIN_FREE_DISK_BYTES = 256 * 1024 ** 2;
const reservations = new Set<{ owner: string; bytes: number }>();

// Reserve the archive and the largest expected staging copy until cleanup finishes.
export function backupReservationBytes(archiveBytes = MAX_BACKUP_BYTES) {
  return archiveBytes + MAX_BACKUP_CONTENT_BYTES;
}

export async function reserveTransfer(owner: string, bytes: number, directory: string) {
  const active = [...reservations];
  const owned = active.filter(transfer => transfer.owner === owner);
  const ownBytes = owned.reduce((sum, transfer) => sum + transfer.bytes, 0);
  const totalBytes = active.reduce((sum, transfer) => sum + transfer.bytes, 0);
  if (owned.length >= MAX_TRANSFERS_PER_OWNER || active.length >= MAX_TRANSFERS ||
      ownBytes + bytes > MAX_RESERVED_PER_OWNER || totalBytes + bytes > MAX_RESERVED) return undefined;
  const reservation = { owner, bytes };
  reservations.add(reservation);
  try {
    const disk = await statfs(directory);
    if (disk.bavail * disk.bsize >= MIN_FREE_DISK_BYTES + totalBytes + bytes) {
      return () => { reservations.delete(reservation); };
    }
  } catch (error) {
    reservations.delete(reservation);
    throw error;
  }
  reservations.delete(reservation);
  return undefined;
}

export const STREAM_REQUEST_TIMEOUT_MS = 15 * 60_000;
export const CHUNK_REQUEST_TIMEOUT_MS = 60_000;
