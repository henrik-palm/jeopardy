import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

export const boardUploadDirectory = path.join(process.env.DATA_DIR ?? './data', '.board-uploads');
let prepareDirectory: Promise<void> | undefined;

export function prepareBoardUploadDirectory() {
  // Transfer state lives in one process. A replacement process starts with empty staging.
  prepareDirectory ??= (async () => {
    await rm(boardUploadDirectory, { recursive: true, force: true });
    await mkdir(boardUploadDirectory, { recursive: true, mode: 0o700 });
  })().catch(error => {
    prepareDirectory = undefined;
    throw error;
  });
  return prepareDirectory;
}
