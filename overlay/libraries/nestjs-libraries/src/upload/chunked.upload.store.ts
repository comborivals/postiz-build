// Chunked uploads over MCP tool calls (comborivals/postiz-build overlay).
//
// An agent whose files live in its own sandbox can neither open the upload
// widget nor reach a presigned URL, so it sends the file as base64 chunks in
// tool calls: start -> chunk (any order, re-sending an index replaces it) ->
// finish. The parts wait on local disk of the backend process; finish checks
// the size and sha256, sniffs the real type from the bytes and streams the
// parts into storage through the caller's save function.
//
// Only node built-ins here, so the store is tested on its own.
import { createHash, randomBytes } from 'crypto';
import { createReadStream } from 'fs';
import { mkdir, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { Readable } from 'stream';

export const CHUNKED_UPLOAD_LIMITS = {
  // one file
  maxFileBytes: 100 * 1024 * 1024,
  // Postiz's own cap for images (custom.upload.validation getMaxSize)
  maxImageBytes: 10 * 1024 * 1024,
  // raw bytes in one chunk (base64 makes the MCP message about a third larger)
  maxChunkBytes: 1024 * 1024,
  // an upload not finished by then is dropped with its parts
  ttlMs: 30 * 60 * 1000,
  // unfinished uploads one organization may hold at once
  maxOpenPerOrg: 5,
};

export type ChunkedUploadLimits = typeof CHUNKED_UPLOAD_LIMITS;

export interface SniffedMedia {
  mime: string;
  ext: string;
  kind: 'image' | 'video';
}

export const SUPPORTED_TYPES_TEXT =
  'PNG, JPEG, WebP or GIF images, or MP4 videos';

// ISO base media brands that are an MP4 video. 'qt  ' is QuickTime (MOV);
// HEIC/AVIF images and M4A audio use the same box layout with other brands
const MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'M4VP',
  'M4VH',
  'dash',
  'mmp4',
  'MSNV',
  'NDAS',
  'f4v ',
]);

const ascii = (buf: Buffer, start: number, end: number) =>
  buf.subarray(start, end).toString('latin1');

// Decides the type from the first bytes only; the name and the declared type
// are never trusted. Returns 'quicktime' for MOV so the caller can explain why
// it is refused, null for anything else that is not supported
export function sniffMedia(head: Buffer): SniffedMedia | 'quicktime' | null {
  if (
    head.length >= 8 &&
    head
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return { mime: 'image/png', ext: 'png', kind: 'image' };
  }
  if (
    head.length >= 3 &&
    head[0] === 0xff &&
    head[1] === 0xd8 &&
    head[2] === 0xff
  ) {
    return { mime: 'image/jpeg', ext: 'jpg', kind: 'image' };
  }
  if (head.length >= 6) {
    const gif = ascii(head, 0, 6);
    if (gif === 'GIF87a' || gif === 'GIF89a') {
      return { mime: 'image/gif', ext: 'gif', kind: 'image' };
    }
  }
  if (
    head.length >= 12 &&
    ascii(head, 0, 4) === 'RIFF' &&
    ascii(head, 8, 12) === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp', kind: 'image' };
  }
  if (head.length >= 12 && ascii(head, 4, 8) === 'ftyp') {
    const brand = ascii(head, 8, 12);
    if (brand === 'qt  ') {
      return 'quicktime';
    }
    if (MP4_BRANDS.has(brand)) {
      return { mime: 'video/mp4', ext: 'mp4', kind: 'video' };
    }
  }
  return null;
}

// Every refusal the caller should show the agent as is
export class ChunkedUploadError extends Error {}

interface UploadState {
  id: string;
  org: string;
  filename: string;
  totalBytes: number;
  sha256: string;
  expiresAt: number;
  dir: string;
  // index -> raw bytes of that chunk
  parts: Map<number, number>;
  received: number;
  finishing: boolean;
}

export interface StartInput {
  filename: string;
  mimeType: string;
  totalBytes: number;
  sha256: string;
}

export interface SaveInput {
  stream: Readable;
  mime: string;
  ext: string;
  filename: string;
  size: number;
}

const DECLARED_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'video/mp4',
]);

export const MOV_REFUSED_TEXT =
  'MOV (QuickTime) files cannot be stored on this server and it has no video converter. Convert the file to MP4 (H.264 video, AAC audio) and upload that instead';

// Checks what the caller declares before any byte is sent; shared by the
// chunked upload and the upload ticket. The bytes are checked again at the
// end (size, sha256, sniffed type): the declared values are never trusted
export function checkStartInput(
  input: StartInput,
  limits: ChunkedUploadLimits = CHUNKED_UPLOAD_LIMITS
) {
  const filename = String(input.filename || '')
    .split(/[\\/]/)
    .pop()!
    .trim();
  if (!filename || filename.length > 255) {
    throw new ChunkedUploadError(
      'filename must be a file name of 1 to 255 characters'
    );
  }
  const mimeType = String(input.mimeType || '').toLowerCase();
  if (mimeType === 'video/quicktime') {
    throw new ChunkedUploadError(MOV_REFUSED_TEXT);
  }
  if (!DECLARED_TYPES.has(mimeType)) {
    throw new ChunkedUploadError(
      `Unsupported mimeType ${mimeType || '(none)'}: send ${SUPPORTED_TYPES_TEXT}`
    );
  }
  const totalBytes = input.totalBytes;
  if (
    !Number.isSafeInteger(totalBytes) ||
    totalBytes < 1 ||
    totalBytes > limits.maxFileBytes
  ) {
    throw new ChunkedUploadError(
      `totalBytes must be a whole number from 1 to ${limits.maxFileBytes}`
    );
  }
  if (mimeType.startsWith('image/') && totalBytes > limits.maxImageBytes) {
    throw new ChunkedUploadError(
      `Images may be at most ${limits.maxImageBytes} bytes`
    );
  }
  const sha256 = String(input.sha256 || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new ChunkedUploadError(
      'sha256 must be the 64-character hex SHA-256 of the whole file'
    );
  }
  return { filename, mimeType, totalBytes, sha256 };
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export class ChunkedUploadStore {
  private uploads = new Map<string, UploadState>();
  private limits: ChunkedUploadLimits;
  private now: () => number;
  private ready: Promise<void>;
  private timer?: NodeJS.Timeout;

  constructor(
    private root: string,
    options: { limits?: Partial<ChunkedUploadLimits>; now?: () => number } = {}
  ) {
    this.limits = { ...CHUNKED_UPLOAD_LIMITS, ...(options.limits || {}) };
    this.now = options.now || Date.now;
    // parts left by an earlier process belong to uploads nobody can finish
    this.ready = rm(root, { recursive: true, force: true })
      .then(() => mkdir(root, { recursive: true }))
      .then(() => undefined);
  }

  // Drops expired uploads every minute; unref so it never keeps the process up
  startSweeper(everyMs = 60 * 1000) {
    if (!this.timer) {
      this.timer = setInterval(() => {
        this.sweep().catch(() => undefined);
      }, everyMs);
      this.timer.unref();
    }
  }

  stopSweeper() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async sweep() {
    const now = this.now();
    const expired = [...this.uploads.values()].filter(
      (u) => u.expiresAt <= now && !u.finishing
    );
    await Promise.all(expired.map((u) => this.drop(u)));
    return expired.length;
  }

  async start(org: string, input: StartInput) {
    await this.ready;
    await this.sweep();

    const { filename, totalBytes, sha256 } = checkStartInput(input, this.limits);
    const open = [...this.uploads.values()].filter((u) => u.org === org);
    if (open.length >= this.limits.maxOpenPerOrg) {
      throw new ChunkedUploadError(
        `Too many unfinished uploads (${open.length}); finish them or wait until they expire`
      );
    }

    const id = randomBytes(16).toString('hex');
    const dir = join(this.root, id);
    await mkdir(dir, { recursive: true });
    const expiresAt = this.now() + this.limits.ttlMs;
    this.uploads.set(id, {
      id,
      org,
      filename,
      totalBytes,
      sha256,
      expiresAt,
      dir,
      parts: new Map(),
      received: 0,
      finishing: false,
    });

    return {
      uploadId: id,
      maxChunkBytes: this.limits.maxChunkBytes,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  async chunk(org: string, uploadId: string, index: number, dataBase64: string) {
    const upload = await this.get(org, uploadId);
    if (!Number.isSafeInteger(index) || index < 0 || index >= upload.totalBytes) {
      throw new ChunkedUploadError(
        'index must be a whole number counted from 0'
      );
    }
    const text = String(dataBase64 || '').replace(/\s+/g, '');
    if (!text || text.length % 4 !== 0 || !BASE64.test(text)) {
      throw new ChunkedUploadError('dataBase64 must be standard base64');
    }
    const data = Buffer.from(text, 'base64');
    if (data.length < 1 || data.length > this.limits.maxChunkBytes) {
      throw new ChunkedUploadError(
        `A chunk must hold 1 to ${this.limits.maxChunkBytes} bytes`
      );
    }
    const previous = upload.parts.get(index) || 0;
    const received = upload.received - previous + data.length;
    if (received > upload.totalBytes) {
      throw new ChunkedUploadError(
        `The chunks would hold ${received} bytes, more than totalBytes ${upload.totalBytes}`
      );
    }

    // accounted before the write so concurrent chunks see each other
    upload.parts.set(index, data.length);
    upload.received = received;
    try {
      await writeFile(this.partPath(upload, index), data);
    } catch (err) {
      if (previous) {
        upload.parts.set(index, previous);
      } else {
        upload.parts.delete(index);
      }
      upload.received = upload.received - data.length + previous;
      throw err;
    }

    return {
      index,
      received: upload.received,
      totalBytes: upload.totalBytes,
    };
  }

  async finish<T>(
    org: string,
    uploadId: string,
    save: (input: SaveInput) => Promise<T>
  ): Promise<T> {
    const upload = await this.get(org, uploadId);

    const indexes = [...upload.parts.keys()].sort((a, b) => a - b);
    const last = indexes.length ? indexes[indexes.length - 1] : -1;
    const missing: number[] = [];
    for (let i = 0; i <= last && missing.length < 20; i++) {
      if (!upload.parts.has(i)) {
        missing.push(i);
      }
    }
    if (missing.length) {
      throw new ChunkedUploadError(
        `Missing chunk index ${missing.join(', ')}; send it and call finish again`
      );
    }
    if (upload.received !== upload.totalBytes) {
      throw new ChunkedUploadError(
        `Received ${upload.received} of ${upload.totalBytes} bytes; send chunk index ${last + 1} onwards and call finish again`
      );
    }

    upload.finishing = true;
    try {
      const { sha256, head } = await this.digest(upload, indexes);
      if (sha256 !== upload.sha256) {
        await this.drop(upload);
        throw new ChunkedUploadError(
          'The sha256 of the received bytes does not match the one given at start; the upload was discarded, start again'
        );
      }
      const sniffed = sniffMedia(head);
      if (sniffed === 'quicktime') {
        await this.drop(upload);
        throw new ChunkedUploadError(MOV_REFUSED_TEXT);
      }
      if (!sniffed) {
        await this.drop(upload);
        throw new ChunkedUploadError(
          `The file content is not one of ${SUPPORTED_TYPES_TEXT}; the upload was discarded`
        );
      }
      if (sniffed.kind === 'image' && upload.totalBytes > this.limits.maxImageBytes) {
        await this.drop(upload);
        throw new ChunkedUploadError(
          `Images may be at most ${this.limits.maxImageBytes} bytes; the upload was discarded`
        );
      }

      const result = await save({
        stream: Readable.from(this.readParts(upload, indexes)),
        mime: sniffed.mime,
        ext: sniffed.ext,
        filename: upload.filename,
        size: upload.totalBytes,
      });
      await this.drop(upload);
      return result;
    } catch (err) {
      // a failed save keeps the parts so finish can simply be called again
      upload.finishing = false;
      throw err;
    }
  }

  // for tests
  has(uploadId: string) {
    return this.uploads.has(uploadId);
  }

  partDir(uploadId: string) {
    return join(this.root, uploadId);
  }

  private async get(org: string, uploadId: string) {
    await this.ready;
    const upload = this.uploads.get(String(uploadId || ''));
    // another organization's upload answers exactly like a missing one
    if (!upload || upload.org !== org) {
      throw new ChunkedUploadError(
        'Upload not found; it may have expired, been finished or discarded. Start a new one'
      );
    }
    if (upload.expiresAt <= this.now()) {
      await this.drop(upload);
      throw new ChunkedUploadError(
        'Upload expired (uploads must finish within 30 minutes of start); start a new one'
      );
    }
    if (upload.finishing) {
      throw new ChunkedUploadError('Upload is being finished');
    }
    return upload;
  }

  private partPath(upload: UploadState, index: number) {
    return join(upload.dir, `${index}.part`);
  }

  private async digest(upload: UploadState, indexes: number[]) {
    const hash = createHash('sha256');
    const headParts: Buffer[] = [];
    let headBytes = 0;
    for await (const data of this.readParts(upload, indexes)) {
      hash.update(data);
      if (headBytes < 64) {
        headParts.push(data);
        headBytes += data.length;
      }
    }
    return {
      sha256: hash.digest('hex'),
      head: Buffer.concat(headParts).subarray(0, 64),
    };
  }

  private async *readParts(upload: UploadState, indexes: number[]) {
    for (const index of indexes) {
      for await (const data of createReadStream(this.partPath(upload, index))) {
        yield data as Buffer;
      }
    }
  }

  private async drop(upload: UploadState) {
    this.uploads.delete(upload.id);
    await rm(upload.dir, { recursive: true, force: true });
  }
}
