import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ensureLegacyOwnership } from '../src/storage/legacyOwnership.js';
import { ssoOwnerId } from '../src/middleware/adminAuth.js';

const alice = { id: ssoOwnerId('https://sso.example', 'alice'), name: 'Alice', sso: true };
const bob = { id: ssoOwnerId('https://sso.example', 'bob'), name: 'Bob', sso: true };
const read = (file: string) => fs.readFile(file, 'utf8').then(JSON.parse);

async function fixture() {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'jeopardy-claim-'));
  await fs.mkdir(path.join(dir, 'boards'));
  await fs.mkdir(path.join(dir, 'media'));
  await fs.mkdir(path.join(dir, 'media-owners'));
  const original = { id: 'legacy', name: 'Legacy', categories: [{ name: 'Keep', questions: [{ clue: 'Question', response: 'Answer', mediaUrl: '/media/old.mp3' }] }] };
  for (const [file, value] of Object.entries({
    'boards/legacy.json': original,
    'boards/local.json': { id: 'local', ownerId: 'local' },
    'boards/owned.json': { id: 'owned', ownerId: bob.id },
    'media-owners/local.mp3.json': { ownerId: 'local' },
    'media-owners/owned.mp3.json': { ownerId: bob.id },
  })) await fs.writeFile(path.join(dir, file), JSON.stringify(value));
  for (const file of ['old.mp3', 'local.mp3', 'owned.mp3']) await fs.writeFile(path.join(dir, 'media', file), 'audio bytes');
  return { dir, original };
}

test('simultaneous SSO logins assign every legacy board/upload to one owner and preserve content', async () => {
  const { dir, original } = await fixture();
  try {
    await ensureLegacyOwnership({ id: 'local', name: 'Local', sso: false }, dir);
    await assert.rejects(fs.readFile(path.join(dir, 'legacy-ownership.json')), { code: 'ENOENT' });
    await Promise.all([ensureLegacyOwnership(alice, dir), ensureLegacyOwnership(bob, dir), ensureLegacyOwnership(alice, dir)]);
    assert.deepEqual(await read(path.join(dir, 'boards/legacy.json')), { ...original, ownerId: alice.id });
    assert.equal((await read(path.join(dir, 'boards/local.json'))).ownerId, alice.id);
    assert.equal((await read(path.join(dir, 'boards/owned.json'))).ownerId, bob.id);
    for (const file of ['old.mp3', 'local.mp3']) {
      assert.equal((await read(path.join(dir, 'media-owners', `${file}.json`))).ownerId, alice.id);
      assert.equal(await fs.readFile(path.join(dir, 'media', file), 'utf8'), 'audio bytes');
    }
    assert.equal((await read(path.join(dir, 'media-owners/owned.mp3.json'))).ownerId, bob.id);
    assert.deepEqual(await read(path.join(dir, 'legacy-ownership.json')), { ownerId: alice.id, complete: true });

    // A fresh process must honor the saved owner and completion marker.
    await fs.writeFile(path.join(dir, 'boards/later.json'), JSON.stringify({ id: 'later' }));
    await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
      'import { ensureLegacyOwnership } from "./src/storage/legacyOwnership.ts"; await ensureLegacyOwnership(JSON.parse(process.argv[1]), process.argv[2]);',
      JSON.stringify(bob), dir]);
    assert.equal((await read(path.join(dir, 'boards/legacy.json'))).ownerId, alice.id);
    assert.equal((await read(path.join(dir, 'boards/later.json'))).ownerId, undefined);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('an interrupted claim is retried for its original owner even when a different user signs in', async () => {
  const { dir, original } = await fixture();
  try {
    await fs.writeFile(path.join(dir, 'boards/broken.json'), '{broken');
    await assert.rejects(ensureLegacyOwnership(alice, dir));
    assert.deepEqual(await read(path.join(dir, 'legacy-ownership.json')), { ownerId: alice.id, complete: false });
    await fs.writeFile(path.join(dir, 'boards/broken.json'), JSON.stringify({ id: 'repaired' }));
    // Restart while the migration is incomplete; the second user cannot take over.
    await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
      'import { ensureLegacyOwnership } from "./src/storage/legacyOwnership.ts"; await ensureLegacyOwnership(JSON.parse(process.argv[1]), process.argv[2]);',
      JSON.stringify(bob), dir]);
    assert.deepEqual(await read(path.join(dir, 'boards/legacy.json')), { ...original, ownerId: alice.id });
    assert.equal((await read(path.join(dir, 'boards/broken.json'))).ownerId, alice.id);
    await ensureLegacyOwnership(bob, dir);
    assert.deepEqual(await read(path.join(dir, 'legacy-ownership.json')), { ownerId: alice.id, complete: true });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
