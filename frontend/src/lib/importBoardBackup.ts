import { BACKUP_CHUNK_BYTES, MAX_BACKUP_BYTES } from '@shared/limits';
import { hostFetch } from './hostAuth';

type ImportResult =
  | { status: 'uploading' | 'importing' }
  | { status: 'complete'; boardId: string }
  | { status: 'failed'; error: string };

const uploadsUrl = '/api/boards/import/uploads';

function delay(milliseconds: number) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function retryRequest(url: string, init?: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const response = await hostFetch(url, init).catch(error => {
      if (attempt === 2) throw error;
    });
    if (response) {
      const { status } = response;
      const retryable = status === 408 || status === 429 || status >= 500
        || (status === 409 && init?.method === 'PUT');
      if (!retryable || attempt === 2) return response;
    }
    await delay(500 * 2 ** attempt);
  }
}

async function checkResponse(response: Response) {
  if (response.ok) return response;
  const data = await response.json().catch(() => null);
  if (typeof data?.error === 'string') throw new Error(data.error);
  if (response.status === 401 || response.status === 403) throw new Error('Sign in again to import a board.');
  throw new Error(`Could not import the board (HTTP ${response.status}).`);
}

export async function importBoardBackup(file: File, onProgress: (progress: string) => void): Promise<string> {
  if (file.size > MAX_BACKUP_BYTES) throw new Error('The ZIP exceeds the board backup size limit.');
  onProgress('Uploading ZIP… 0%');
  const started = await checkResponse(await hostFetch(uploadsUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ size: file.size }),
  }));
  const { id } = await started.json();
  const uploadUrl = `${uploadsUrl}/${id}`;
  for (let offset = 0; offset < file.size; offset += BACKUP_CHUNK_BYTES) {
    const end = Math.min(offset + BACKUP_CHUNK_BYTES, file.size);
    await checkResponse(await retryRequest(`${uploadUrl}/chunks/${offset / BACKUP_CHUNK_BYTES}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file.slice(offset, end),
    }));
    onProgress(`Uploading ZIP… ${Math.floor(end / file.size * 100)}%`);
  }

  onProgress('Restoring board…');
  const finish = await checkResponse(await retryRequest(`${uploadUrl}/finish`, { method: 'POST' }));
  let result: ImportResult = await finish.json();
  while (result.status === 'importing') {
    await delay(1000);
    const status = await checkResponse(await retryRequest(uploadUrl));
    result = await status.json();
  }
  if (result.status === 'complete') return result.boardId;
  throw new Error(result.status === 'failed' ? result.error : 'The ZIP upload is incomplete.');
}
