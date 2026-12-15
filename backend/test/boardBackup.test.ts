import { mediaFixture } from './mediaFixtures.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import { BACKUP_CHUNK_BYTES, MAX_BACKUP_BYTES } from '../src/shared/limits.js';
import type { Board } from '../src/types.js';

test('board backups restore a complete playable copy and reject damaged archives', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'jeopardy-backup-test-'));
  const data = path.join(directory, 'data');
  const passcode = 'backup-test-passcode';
  const previous = { ...process.env };
  process.env.DATA_DIR = data;
  process.env.HOST_PASSCODE = passcode;
  delete process.env.PROXY_AUTH_TOKEN;
  t.after(async () => {
    for (const key of ['DATA_DIR', 'HOST_PASSCODE', 'PROXY_AUTH_TOKEN', 'SSO_ISSUER']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await rm(directory, { recursive: true, force: true });
  });

  const { default: boardsRouter } = await import('../src/routes/boards.js');
  const { serveMedia } = await import('../src/routes/serveMedia.js');
  const { default: mediaRouter } = await import('../src/routes/media.js');
  const app = express();
  app.use(express.json());
  app.use('/boards', boardsRouter);
  app.use('/uploads', mediaRouter);
  app.use('/media', serveMedia);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { 'X-Host-Passcode': passcode };

  async function upload(type: string, bytes: Uint8Array<ArrayBuffer>, auth: HeadersInit = headers): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type }), 'media');
    const response = await fetch(`${base}/uploads/upload`, { method: 'POST', headers: auth, body: form });
    assert.equal(response.status, 200);
    return (await response.json()).url;
  }

  async function createBoard(payload: unknown, auth: Record<string, string> = headers): Promise<Board> {
    const response = await fetch(`${base}/boards`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(response.status, 201);
    return response.json();
  }

  function importBackup(file: Buffer, auth: HeadersInit = headers) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file)]), 'board.zip');
    return fetch(`${base}/boards/import`, { method: 'POST', headers: auth, body: form });
  }

  const image = await upload('image/png', mediaFixture('.png'));
  const audio = await upload('audio/mpeg', mediaFixture('.mp3'));
  const video = await upload('video/mp4', mediaFixture('.mp4'));
  const youtube = 'https://www.youtube.com/watch?v=example';
  const question = {
    id: 'question', value: 200, clue: 'A clue', response: 'A response', isDailyDouble: true,
    mediaType: 'image', mediaUrl: image, clueAudioUrl: audio, responseMediaType: 'youtube', responseMediaUrl: youtube,
  };
  const finalJeopardy = {
    category: 'Final', clue: 'Final clue', response: 'Final response', timerSeconds: 30,
    mediaType: 'video', mediaUrl: video, clueAudioUrl: audio, responseMediaType: 'image', responseMediaUrl: image,
  };
  const original = await createBoard({
    name: 'Media night', finalJeopardy,
    rounds: [{ id: 'round', pointValues: [200], categories: [{ id: 'category', name: 'Media', questions: [question] }] }],
  });
  const backupUrl = `${base}/boards/${original.id}/backup`;
  assert.equal((await fetch(backupUrl)).status, 401);
  const exported = await fetch(backupUrl, { headers });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-disposition') ?? '', /\.zip/);
  const backup = Buffer.from(await exported.arrayBuffer());
  assert.equal(backup.includes(Buffer.from('"ownerId"')), false, 'portable backups omit the original account');

  await rm(path.join(data, image), { force: true });
  const missing = await fetch(backupUrl, { headers });
  assert.equal(missing.status, 422);
  assert.match((await missing.json()).error, /Missing uploaded media/);

  // Point the app at an empty data directory before importing the archive.
  await rename(data, path.join(directory, 'original'));
  assert.equal((await importBackup(backup, {})).status, 401);

  const damaged = Buffer.from(backup);
  const videoOffset = damaged.indexOf('video fixture marker');
  assert.ok(videoOffset >= 0);
  damaged[videoOffset] = 'V'.charCodeAt(0);
  const rejected = await importBackup(damaged);
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).error, /Damaged backup file/);
  assert.deepEqual(await readdir(data), ['.board-uploads']);
  assert.deepEqual(await readdir(path.join(data, '.board-uploads')), []);

  const imported = await importBackup(backup);
  assert.equal(imported.status, 201);
  const { id } = await imported.json() as Board;
  assert.notEqual(id, original.id);
  const copy = await (await fetch(`${base}/boards/${id}`, { headers })).json() as Board;
  const copiedClue = copy.rounds[0].categories[0].questions[0];
  const copiedFinal = copy.finalJeopardy!;
  assert.deepEqual(copiedClue, { ...question, mediaUrl: copiedClue.mediaUrl, clueAudioUrl: copiedClue.clueAudioUrl });
  assert.deepEqual(copiedFinal, {
    ...finalJeopardy, mediaUrl: copiedFinal.mediaUrl, clueAudioUrl: copiedClue.clueAudioUrl, responseMediaUrl: copiedClue.mediaUrl,
  });
  const cookie = (await fetch(`${base}/boards/${id}`, { headers })).headers.get('set-cookie')!;
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  for (const [url, originalUrl, bytes] of [
    [copiedClue.mediaUrl, image, mediaFixture('.png')],
    [copiedClue.clueAudioUrl, audio, mediaFixture('.mp3')],
    [copiedFinal.mediaUrl, video, mediaFixture('.mp4')],
  ]) {
    assert.notEqual(url, originalUrl);
    assert.equal((await fetch(`${base}${url}`)).status, 404);
    const response = await fetch(`${base}${url}`, { headers: { Cookie: cookie.split(';')[0] } });
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(bytes as Uint8Array));
  }
  assert.equal((await readdir(path.join(data, 'media'))).length, 3);

  const secondImport = await importBackup(backup);
  assert.equal(secondImport.status, 201);
  const second = await secondImport.json() as Board;
  assert.notEqual(second.id, copy.id);
  assert.notEqual(second.finalJeopardy!.mediaUrl, copiedFinal.mediaUrl);

  const legacy = await createBoard({ name: 'Old export', categories: original.rounds[0].categories });
  assert.equal(legacy.rounds[0].categories[0].questions[0].id, question.id);

  // After enabling SSO, backup access and imported media follow account ownership.
  process.env.PROXY_AUTH_TOKEN = 'proxy-secret';
  process.env.SSO_ISSUER = 'https://sso.example';
  const sso = (subject: string) => ({ 'X-Jeopardy-Admin': 'proxy-secret', 'X-Auth-Request-User': subject });
  const ownedBackupUrl = `${base}/boards/${copy.id}/backup`;
  assert.equal((await fetch(ownedBackupUrl, { headers: sso('alice') })).status, 200);
  assert.equal((await fetch(ownedBackupUrl, { headers: sso('bob') })).status, 404);
  const ssoImport = await importBackup(backup, sso('bob'));
  assert.equal(ssoImport.status, 201);
  const bobCopy = await ssoImport.json() as Board;
  assert.equal(bobCopy.ownerId, JSON.stringify(['https://sso.example', 'bob']));
  assert.equal(bobCopy.shared, undefined);
  assert.equal((await fetch(`${base}/boards/${bobCopy.id}`, { headers: sso('alice') })).status, 404);
  const protectedUrl = `${base}${bobCopy.finalJeopardy!.mediaUrl}`;
  assert.equal((await fetch(protectedUrl, { headers: sso('bob') })).status, 200);
  const videoRange = await fetch(protectedUrl, { headers: { ...sso('bob'), Range: 'bytes=0-7' } });
  assert.equal(videoRange.status, 206);
  assert.match(videoRange.headers.get('RateLimit-Policy') ?? '', /q=600/);
  assert.deepEqual(Buffer.from(await videoRange.arrayBuffer()), Buffer.from(mediaFixture('.mp4').subarray(0, 8)));
  assert.equal((await fetch(protectedUrl, { headers: sso('alice') })).status, 404);
  const fabricated = await createBoard({ name: 'Foreign media reference', finalJeopardy: bobCopy.finalJeopardy }, sso('alice'));
  assert.equal((await fetch(`${base}/boards/${fabricated.id}/backup`, { headers: sso('alice') })).status, 422);
  const sharing = await fetch(`${base}/boards/${bobCopy.id}/sharing`, {
    method: 'PATCH',
    headers: { ...sso('bob'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ shared: true }),
  });
  assert.equal(sharing.status, 200);
  assert.equal((await fetch(protectedUrl, { headers: sso('alice'), method: 'HEAD' })).status, 200);
  assert.equal((await fetch(protectedUrl)).status, 404);
  const filename = path.basename(bobCopy.finalJeopardy!.mediaUrl!);
  const mediaOwner = JSON.parse(await readFile(path.join(data, 'media-owners', `${filename}.json`), 'utf8'));
  assert.equal(mediaOwner.ownerId, bobCopy.ownerId);
  assert.equal((await fetch(`${base}/uploads/${filename}`, { method: 'DELETE', headers: sso('alice') })).status, 404);
  assert.equal((await fetch(`${base}/uploads/${filename}`, { method: 'DELETE', headers: sso('bob') })).status, 204);

  const bigVideoBytes = new Uint8Array(BACKUP_CHUNK_BYTES);
  bigVideoBytes.set(mediaFixture('.mp4'));
  const bigVideo = await upload('video/mp4', bigVideoBytes, sso('bob'));
  const bigBoard = await createBoard({
    name: 'Large backup',
    finalJeopardy: { ...finalJeopardy, mediaUrl: bigVideo, clueAudioUrl: undefined, responseMediaUrl: undefined },
  }, sso('bob'));
  const bigExport = await fetch(`${base}/boards/${bigBoard.id}/backup`, { headers: sso('bob') });
  assert.equal(bigExport.status, 200);
  const bigBackup = await bigExport.blob();
  assert.ok(bigBackup.size > BACKUP_CHUNK_BYTES);

  const uploads = `${base}/boards/import/uploads`;
  const start = (size: number) => fetch(uploads, {
    method: 'POST',
    headers: { ...sso('bob'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ size }),
  });
  assert.equal((await start(MAX_BACKUP_BYTES + 1)).status, 413);
  const started = await start(bigBackup.size);
  assert.equal(started.status, 201);
  const { id: uploadId } = await started.json();
  const uploadUrl = `${uploads}/${uploadId}`;
  const putChunk = (index: number, body: Blob, subject = 'bob') => fetch(`${uploadUrl}/chunks/${index}`, {
    method: 'PUT',
    headers: { ...sso(subject), 'Content-Type': 'application/octet-stream' },
    body,
  });
  const finish = () => fetch(`${uploadUrl}/finish`, { method: 'POST', headers: sso('bob') });
  const first = bigBackup.slice(0, BACKUP_CHUNK_BYTES);
  const last = bigBackup.slice(BACKUP_CHUNK_BYTES);
  assert.equal((await putChunk(0, first.slice(0, 1), 'alice')).status, 404);
  assert.equal((await putChunk(0, first.slice(0, 1))).status, 400);
  assert.equal((await putChunk(1, last)).status, 409);
  assert.equal((await finish()).status, 409);
  assert.equal((await putChunk(0, first)).status, 204);
  assert.equal((await putChunk(0, first)).status, 204);
  assert.equal((await putChunk(1, last)).status, 204);
  assert.equal((await finish()).status, 202);

  let result;
  for (let attempt = 0; attempt < 100; attempt++) {
    const status = await fetch(uploadUrl, { headers: sso('bob') });
    assert.equal(status.status, 200);
    result = await status.json();
    if (result.status !== 'importing') break;
    await delay(50);
  }
  assert.equal(result?.status, 'complete', JSON.stringify(result));
  assert.deepEqual(await (await finish()).json(), result, 'repeating finish returns the same board');
  assert.equal((await fetch(uploadUrl, { headers: sso('alice') })).status, 404);
  const restored = await (await fetch(`${base}/boards/${result.boardId}`, { headers: sso('bob') })).json() as Board;
  assert.equal(restored.ownerId, bobCopy.ownerId);
  assert.equal(restored.name, bigBoard.name);
  const restoredVideo = await fetch(`${base}${restored.finalJeopardy!.mediaUrl}`, { headers: sso('bob') });
  assert.equal(restoredVideo.status, 200);
  assert.deepEqual(Buffer.from(await restoredVideo.arrayBuffer()), Buffer.from(bigVideoBytes));
});
