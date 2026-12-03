import fs from 'node:fs/promises';
import path from 'node:path';

// Run offline after a backup. Never transfer an already-owned SSO resource.
const [issuer, subject, ...extra] = process.argv.slice(2);
if (!issuer || !subject || extra.length) {
  console.error('Usage: npm run migrate:owners -- <exact-issuer-url> <stable-user-subject>');
  process.exit(1);
}
const ownerId = JSON.stringify([issuer, subject]);
const dataDir = process.env.DATA_DIR ?? './data';
let count = 0;
async function files(dir: string) {
  return fs.readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
}
async function assign(file: string) {
  const data = await fs.readFile(file, 'utf8').then(JSON.parse);
  if (data.ownerId && data.ownerId !== 'local') return;
  const temp = `${file}.migration-tmp`;
  await fs.writeFile(temp, JSON.stringify({ ...data, ownerId }, null, 2));
  await fs.rename(temp, file);
  count++;
}
const boards = path.join(dataDir, 'boards');
for (const file of await files(boards)) {
  if (file.endsWith('.json')) await assign(path.join(boards, file));
}
const owners = path.join(dataDir, 'media-owners');
await fs.mkdir(owners, { recursive: true });
for (const file of await files(path.join(dataDir, 'media'))) {
  const ownerFile = path.join(owners, `${file}.json`);
  try { await assign(ownerFile); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    await fs.writeFile(ownerFile, JSON.stringify({ ownerId }), { flag: 'wx' });
    count++;
  }
}
console.log(`Assigned ${count} legacy boards/uploads to ${subject} at ${issuer}.`);
