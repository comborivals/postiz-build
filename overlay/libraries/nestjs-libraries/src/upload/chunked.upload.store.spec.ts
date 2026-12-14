import { createHash, randomBytes } from 'crypto';
import { existsSync } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import {
  ChunkedUploadError,
  ChunkedUploadStore,
  SaveInput,
  sniffMedia,
} from './chunked.upload.store';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = (size: number) =>
  Buffer.concat([PNG_MAGIC, randomBytes(size - PNG_MAGIC.length)]);
const mp4 = (size: number, brand = 'isom') =>
  Buffer.concat([
    Buffer.from([0, 0, 0, 0x20]),
    Buffer.from('ftyp' + brand, 'latin1'),
    randomBytes(size - 12),
  ]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const b64 = (b: Buffer) => b.toString('base64');

const collect = async (stream: Readable) => {
  const parts: Buffer[] = [];
  for await (const p of stream) {
    parts.push(p as Buffer);
  }
  return Buffer.concat(parts);
};

const CHUNK = 1000;

describe('ChunkedUploadStore', () => {
  let root: string;
  let now: number;
  let store: ChunkedUploadStore;

  beforeEach(async () => {
    root = join(await mkdtemp(join(tmpdir(), 'chunked-spec-')), 'uploads');
    now = 1_000_000;
    store = new ChunkedUploadStore(root, {
      now: () => now,
      limits: { maxChunkBytes: CHUNK, maxFileBytes: 10_000, maxImageBytes: 8_000 },
    });
  });

  afterEach(async () => {
    store.stopSweeper();
    await rm(join(root, '..'), { recursive: true, force: true });
  });

  const sendAll = async (org: string, id: string, file: Buffer, skip: number[] = []) => {
    for (let i = 0; i * CHUNK < file.length; i++) {
      if (!skip.includes(i)) {
        await store.chunk(org, id, i, b64(file.subarray(i * CHUNK, (i + 1) * CHUNK)));
      }
    }
  };

  it('stores the exact bytes with the sniffed type (happy path)', async () => {
    const file = png(2_500);
    const { uploadId } = await store.start('org-a', {
      filename: 'dir/photo.png',
      mimeType: 'image/png',
      totalBytes: file.length,
      sha256: sha(file),
    });
    // out of order, and one chunk re-sent: both are fine
    await store.chunk('org-a', uploadId, 2, b64(file.subarray(2000)));
    await store.chunk('org-a', uploadId, 0, b64(Buffer.alloc(CHUNK)));
    await store.chunk('org-a', uploadId, 0, b64(file.subarray(0, 1000)));
    const last = await store.chunk('org-a', uploadId, 1, b64(file.subarray(1000, 2000)));
    expect(last).toEqual({ index: 1, received: 2_500, totalBytes: 2_500 });

    let saved: SaveInput | undefined;
    let bytes = Buffer.alloc(0);
    const result = await store.finish('org-a', uploadId, async (input) => {
      saved = input;
      bytes = await collect(input.stream);
      return { id: 'm1', path: 'https://x/y.png', status: 'ready' };
    });

    expect(result).toEqual({ id: 'm1', path: 'https://x/y.png', status: 'ready' });
    expect(saved).toMatchObject({ mime: 'image/png', ext: 'png', filename: 'photo.png', size: 2_500 });
    expect(bytes.equals(file)).toBe(true);
    expect(store.has(uploadId)).toBe(false);
    expect(existsSync(store.partDir(uploadId))).toBe(false);
  });

  it('accepts an MP4 video', async () => {
    const file = mp4(1_200);
    const { uploadId } = await store.start('org-a', {
      filename: 'clip.mp4',
      mimeType: 'video/mp4',
      totalBytes: file.length,
      sha256: sha(file),
    });
    await sendAll('org-a', uploadId, file);
    const result = await store.finish('org-a', uploadId, async (input) => {
      await collect(input.stream);
      return input.mime;
    });
    expect(result).toBe('video/mp4');
  });

  it('refuses a bad checksum and discards the upload', async () => {
    const file = png(1_500);
    const { uploadId } = await store.start('org-a', {
      filename: 'a.png',
      mimeType: 'image/png',
      totalBytes: file.length,
      sha256: sha(png(1_500)),
    });
    await sendAll('org-a', uploadId, file);
    const save = jest.fn();
    await expect(store.finish('org-a', uploadId, save)).rejects.toThrow(/sha256/);
    expect(save).not.toHaveBeenCalled();
    expect(store.has(uploadId)).toBe(false);
    expect(existsSync(store.partDir(uploadId))).toBe(false);
  });

  it('refuses the wrong type by its bytes, whatever the name and declared type say', async () => {
    const file = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(800)]);
    const { uploadId } = await store.start('org-a', {
      filename: 'innocent.png',
      mimeType: 'image/png',
      totalBytes: file.length,
      sha256: sha(file),
    });
    await sendAll('org-a', uploadId, file);
    const save = jest.fn();
    await expect(store.finish('org-a', uploadId, save)).rejects.toThrow(/not one of/);
    expect(save).not.toHaveBeenCalled();
    expect(store.has(uploadId)).toBe(false);
  });

  it('refuses MOV, declared or sniffed', async () => {
    await expect(
      store.start('org-a', { filename: 'a.mov', mimeType: 'video/quicktime', totalBytes: 10, sha256: 'a'.repeat(64) })
    ).rejects.toThrow(/MP4/);

    const file = mp4(900, 'qt  ');
    const { uploadId } = await store.start('org-a', {
      filename: 'a.mp4',
      mimeType: 'video/mp4',
      totalBytes: file.length,
      sha256: sha(file),
    });
    await sendAll('org-a', uploadId, file);
    await expect(store.finish('org-a', uploadId, jest.fn())).rejects.toThrow(/QuickTime/);
  });

  it('refuses an undeclared type at start', async () => {
    await expect(
      store.start('org-a', { filename: 'a.pdf', mimeType: 'application/pdf', totalBytes: 10, sha256: 'a'.repeat(64) })
    ).rejects.toBeInstanceOf(ChunkedUploadError);
  });

  it('names a missing chunk and lets the upload continue', async () => {
    const file = png(2_500);
    const { uploadId } = await store.start('org-a', {
      filename: 'a.png',
      mimeType: 'image/png',
      totalBytes: file.length,
      sha256: sha(file),
    });
    await sendAll('org-a', uploadId, file, [1]);
    await expect(store.finish('org-a', uploadId, jest.fn())).rejects.toThrow(/Missing chunk index 1\b/);

    await store.chunk('org-a', uploadId, 1, b64(file.subarray(1000, 2000)));
    const result = await store.finish('org-a', uploadId, async (i) => (await collect(i.stream)).equals(file));
    expect(result).toBe(true);
  });

  it('reports a missing last chunk', async () => {
    const file = png(2_500);
    const { uploadId } = await store.start('org-a', {
      filename: 'a.png',
      mimeType: 'image/png',
      totalBytes: file.length,
      sha256: sha(file),
    });
    await sendAll('org-a', uploadId, file, [2]);
    await expect(store.finish('org-a', uploadId, jest.fn())).rejects.toThrow(/Received 2000 of 2500 bytes; send chunk index 2/);
  });

  it('expires an unfinished upload after 30 minutes and deletes its parts', async () => {
    const file = png(1_500);
    const { uploadId } = await store.start('org-a', {
      filename: 'a.png',
      mimeType: 'image/png',
      totalBytes: file.length,
      sha256: sha(file),
    });
    await store.chunk('org-a', uploadId, 0, b64(file.subarray(0, 1000)));
    expect(existsSync(store.partDir(uploadId))).toBe(true);

    now += 30 * 60 * 1000 + 1;
    await expect(store.chunk('org-a', uploadId, 1, b64(file.subarray(1000)))).rejects.toThrow(/expired/);
    expect(existsSync(store.partDir(uploadId))).toBe(false);

    // the sweeper drops ones nobody touches again
    const other = await store.start('org-a', {
      filename: 'b.png',
      mimeType: 'image/png',
      totalBytes: 10,
      sha256: 'b'.repeat(64),
    });
    now += 31 * 60 * 1000;
    expect(await store.sweep()).toBe(1);
    expect(store.has(other.uploadId)).toBe(false);
    expect(existsSync(store.partDir(other.uploadId))).toBe(false);
  });

  it("treats another organization's uploadId as not found", async () => {
    const file = png(1_500);
    const { uploadId } = await store.start('org-a', {
      filename: 'a.png',
      mimeType: 'image/png',
      totalBytes: file.length,
      sha256: sha(file),
    });
    await expect(store.chunk('org-b', uploadId, 0, b64(file.subarray(0, 1000)))).rejects.toThrow(/Upload not found/);
    await sendAll('org-a', uploadId, file);
    const save = jest.fn();
    await expect(store.finish('org-b', uploadId, save)).rejects.toThrow(/Upload not found/);
    expect(save).not.toHaveBeenCalled();
    // still intact for its owner
    expect(store.has(uploadId)).toBe(true);
  });

  it('enforces the size limits', async () => {
    await expect(
      store.start('org-a', { filename: 'a.mp4', mimeType: 'video/mp4', totalBytes: 10_001, sha256: 'a'.repeat(64) })
    ).rejects.toThrow(/totalBytes/);
    await expect(
      store.start('org-a', { filename: 'a.png', mimeType: 'image/png', totalBytes: 8_001, sha256: 'a'.repeat(64) })
    ).rejects.toThrow(/Images/);

    const { uploadId } = await store.start('org-a', {
      filename: 'a.png',
      mimeType: 'image/png',
      totalBytes: 1_500,
      sha256: 'a'.repeat(64),
    });
    await expect(store.chunk('org-a', uploadId, 0, b64(randomBytes(CHUNK + 1)))).rejects.toThrow(/1 to 1000 bytes/);
    await store.chunk('org-a', uploadId, 0, b64(randomBytes(CHUNK)));
    await expect(store.chunk('org-a', uploadId, 1, b64(randomBytes(600)))).rejects.toThrow(/more than totalBytes/);
    await expect(store.chunk('org-a', uploadId, 1, 'not base64!')).rejects.toThrow(/base64/);
  });

  it('keeps the parts when saving fails, so finish can be retried', async () => {
    const file = png(1_500);
    const { uploadId } = await store.start('org-a', {
      filename: 'a.png',
      mimeType: 'image/png',
      totalBytes: file.length,
      sha256: sha(file),
    });
    await sendAll('org-a', uploadId, file);
    await expect(
      store.finish('org-a', uploadId, async () => {
        throw new Error('storage down');
      })
    ).rejects.toThrow('storage down');
    const ok = await store.finish('org-a', uploadId, async (i) => (await collect(i.stream)).length);
    expect(ok).toBe(1_500);
  });

  it('limits unfinished uploads per organization', async () => {
    for (let i = 0; i < 5; i++) {
      await store.start('org-a', { filename: 'a.png', mimeType: 'image/png', totalBytes: 10, sha256: 'a'.repeat(64) });
    }
    await expect(
      store.start('org-a', { filename: 'a.png', mimeType: 'image/png', totalBytes: 10, sha256: 'a'.repeat(64) })
    ).rejects.toThrow(/Too many/);
    await store.start('org-b', { filename: 'a.png', mimeType: 'image/png', totalBytes: 10, sha256: 'a'.repeat(64) });
  });
});

describe('sniffMedia', () => {
  it('knows the supported types and nothing else', () => {
    expect(sniffMedia(png(64))).toMatchObject({ mime: 'image/png' });
    expect(sniffMedia(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toMatchObject({ mime: 'image/jpeg' });
    expect(sniffMedia(Buffer.from('GIF89a......'))).toMatchObject({ mime: 'image/gif' });
    expect(sniffMedia(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toMatchObject({ mime: 'image/webp' });
    expect(sniffMedia(mp4(64))).toMatchObject({ mime: 'video/mp4' });
    expect(sniffMedia(mp4(64, 'qt  '))).toBe('quicktime');
    expect(sniffMedia(mp4(64, 'heic'))).toBeNull();
    expect(sniffMedia(mp4(64, 'M4A '))).toBeNull();
    expect(sniffMedia(Buffer.from('RIFF\0\0\0\0WAVEfmt '))).toBeNull();
    expect(sniffMedia(Buffer.from('%PDF-1.7'))).toBeNull();
  });
});
