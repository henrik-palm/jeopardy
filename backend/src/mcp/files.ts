import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, realpath, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';

export const localFilename = z.string().min(1).refine(name =>
  name !== '.' && name !== '..' && !/[\\/:\x00-\x1f]/.test(name),
  'Use a single filename inside JEOPARDY_MCP_FILE_DIR.');

export type RequestOptions = RequestInit & { duplex?: 'half'; timeoutMs?: number };

export function boardFiles(directory: string | (() => Promise<string>) | undefined) {
  async function resolve(name: string) {
    if (!directory) throw new Error('Set JEOPARDY_MCP_FILE_DIR to use local files.');
    const root = typeof directory === 'string' ? directory : await directory();
    return path.join(await realpath(root), localFilename.parse(name));
  }

  async function withInput<T>(name: string, limit: number, use: (file: FileHandle, size: number) => Promise<T>) {
    const source = await resolve(name);
    const entry = await lstat(source);
    if (!entry.isFile()) throw new Error('Choose a regular file.');
    const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino) throw new Error('Choose a regular file.');
      if (stat.size === 0 || stat.size > limit) throw new Error(`The file must contain 1 to ${limit} bytes.`);
      return await use(file, stat.size);
    } finally {
      await file.close();
    }
  }

  return {
    async readJson(name: string, limit: number): Promise<unknown> {
      return withInput(name, limit, async (file, size) => {
        const bytes = Buffer.alloc(size);
        const { bytesRead } = await file.read(bytes, 0, size, 0);
        return JSON.parse(bytes.toString('utf8', 0, bytesRead));
      });
    },
    async upload<T>(name: string, limit: number, contentType: string, extension: string, send: (options: RequestOptions) => Promise<T>) {
      return withInput(name, limit, async (file, size) => {
        const boundary = randomUUID();
        const prefix = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="upload${extension}"\r\nContent-Type: ${contentType}\r\n\r\n`);
        const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
        async function* multipart() {
          yield prefix;
          yield* file.createReadStream({ end: size - 1 });
          yield suffix;
        }
        return send({
          method: 'POST',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': String(prefix.length + size + suffix.length),
          },
          body: Readable.toWeb(Readable.from(multipart())),
          duplex: 'half',
          timeoutMs: 15 * 60_000,
        });
      });
    },
    async download(name: string, request: () => Promise<Response>) {
      const destination = await resolve(name);
      const temporary = path.join(path.dirname(destination), `.jeopardy-${randomUUID()}.tmp`);
      const file = await open(temporary, 'wx', 0o600);
      try {
        const response = await request();
        if (!response.body) throw new Error('The download response had no file body.');
        await pipeline(Readable.fromWeb(response.body), file.createWriteStream());
        await link(temporary, destination);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Choose a new output filename.');
        throw error;
      } finally {
        await file.close();
        await unlink(temporary);
      }
      return { filename: name };
    },
  };
}
