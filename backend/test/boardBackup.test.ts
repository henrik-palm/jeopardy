import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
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
    for (const key of ['DATA_DIR', 'HOST_PASSCODE', 'PROXY_AUTH_TOKEN']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await rm(directory, { recursive: true, force: true });
  });

  const { default: boardsRouter } = await import('../src/routes/boards.js');
  const { default: mediaRouter } = await import('../src/routes/media.js');
  const app = express();
  app.use(express.json());
  app.use('/boards', boardsRouter);
  app.use('/uploads', mediaRouter);
  app.use('/media', express.static(path.join(data, 'media')));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { 'X-Host-Passcode': passcode };

  async function upload(type: string, bytes: string): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type }), 'media');
    const response = await fetch(`${base}/uploads/upload`, { method: 'POST', headers, body: form });
    assert.equal(response.status, 200);
    return (await response.json()).url;
  }

  async function createBoard(payload: unknown): Promise<Board> {
    const response = await fetch(`${base}/boards`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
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

  const image = await upload('image/png', 'image data');
  const audio = await upload('audio/mpeg', 'narration data');
  const video = await upload('video/mp4', 'video data');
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

  await rm(path.join(data, image), { force: true });
  const missing = await fetch(backupUrl, { headers });
  assert.equal(missing.status, 422);
  assert.match((await missing.json()).error, /Missing uploaded media/);

  // Point the app at an empty data directory before importing the archive.
  await rename(data, path.join(directory, 'original'));
  assert.equal((await importBackup(backup, {})).status, 401);

  const damaged = Buffer.from(backup);
  const videoOffset = damaged.indexOf('video data');
  assert.ok(videoOffset >= 0);
  damaged[videoOffset] = 'V'.charCodeAt(0);
  const rejected = await importBackup(damaged);
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).error, /Damaged backup file/);
  assert.deepEqual(await readdir(data), []);

  const imported = await importBackup(backup);
  assert.equal(imported.status, 201);
  const { id } = await imported.json() as Board;
  assert.notEqual(id, original.id);
  const copy = await (await fetch(`${base}/boards/${id}`)).json() as Board;
  const copiedClue = copy.rounds[0].categories[0].questions[0];
  const copiedFinal = copy.finalJeopardy!;
  assert.deepEqual(copiedClue, { ...question, mediaUrl: copiedClue.mediaUrl, clueAudioUrl: copiedClue.clueAudioUrl });
  assert.deepEqual(copiedFinal, {
    ...finalJeopardy, mediaUrl: copiedFinal.mediaUrl, clueAudioUrl: copiedClue.clueAudioUrl, responseMediaUrl: copiedClue.mediaUrl,
  });
  for (const [url, originalUrl, bytes] of [
    [copiedClue.mediaUrl, image, 'image data'],
    [copiedClue.clueAudioUrl, audio, 'narration data'],
    [copiedFinal.mediaUrl, video, 'video data'],
  ]) {
    assert.notEqual(url, originalUrl);
    const response = await fetch(`${base}${url}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), bytes);
  }
  assert.equal((await readdir(path.join(data, 'media'))).length, 3);

  const secondImport = await importBackup(backup);
  assert.equal(secondImport.status, 201);
  const second = await secondImport.json() as Board;
  assert.notEqual(second.id, copy.id);
  assert.notEqual(second.finalJeopardy!.mediaUrl, copiedFinal.mediaUrl);

  const legacy = await createBoard({ name: 'Old export', categories: original.rounds[0].categories });
  assert.equal(legacy.rounds[0].categories[0].questions[0].id, question.id);
});
