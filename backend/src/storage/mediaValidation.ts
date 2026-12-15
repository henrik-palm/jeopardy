import path from 'node:path';
import { fileTypeFromFile } from 'file-type';

const detectedExtensions: Record<string, readonly string[]> = {
  '.jpg': ['jpg'],
  '.png': ['png'],
  '.gif': ['gif'],
  '.webp': ['webp'],
  '.mp4': ['mp4'],
  '.webm': ['webm'],
  '.ogv': ['ogv'],
  '.mp3': ['mp3'],
  '.wav': ['wav'],
  '.ogg': ['ogg', 'oga', 'opus', 'spx'],
  '.m4a': ['m4a', 'mp4'],
  '.aac': ['aac', 'adts'],
  '.flac': ['flac'],
  '.weba': ['webm'],
};

export async function matchesMediaFile(file: string, filename = file): Promise<boolean> {
  try {
    const detected = await fileTypeFromFile(file);
    return !!detected && detectedExtensions[path.extname(filename).toLowerCase()]?.includes(detected.ext) === true;
  } catch (error) {
    if (error instanceof Error && (error.name === 'EndOfStreamError' || error.name === 'FileTypeError')) return false;
    throw error;
  }
}
