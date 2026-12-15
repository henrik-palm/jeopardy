const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZcAAAAASUVORK5CYII=', 'base64');
const mp3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(413)]);
const mp4 = Buffer.concat([Buffer.from('000000186674797069736f6d0000020069736f6d6d703431', 'hex'), Buffer.from('video fixture marker')]);
const wav = Buffer.from('UklGRiQAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA=', 'base64');
const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('OpusHead'), Buffer.alloc(20)]);
const m4a = Buffer.from('00000018667479704d3441200000020069736f6d6d703431', 'hex');
const aac = Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x02, 0x9f, 0xfc, ...Array(25).fill(0)]);
const flac = Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(40)]);
const webm = Buffer.from('1a45dfa3874282847765626d', 'hex');
const types: Record<string, Buffer> = {
  '.png': png, '.mp3': mp3, '.mp4': mp4, '.wav': wav, '.ogg': ogg, '.m4a': m4a,
  '.aac': aac, '.flac': flac, '.weba': webm,
};

export function mediaFixture(extension: string): Uint8Array<ArrayBuffer> {
  const bytes = types[extension];
  if (!bytes) throw new Error(`Missing fixture for ${extension}`);
  return Uint8Array.from(bytes);
}
