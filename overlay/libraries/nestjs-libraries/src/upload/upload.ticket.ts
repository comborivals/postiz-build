// One-time upload tickets (comborivals/postiz-build overlay).
//
// createUploadTicketTool (MCP, needs the API key) declares one file and gets a
// ticket; the agent's sandbox, which holds no API key, then PUTs the raw bytes
// to /api/media-widget/direct/<ticket>. The ticket is the only credential: a
// random 256-bit value, valid 15 minutes, for one request, for the declared
// file only, saved to the organization that asked for it. Only its SHA-256 is
// stored, so the key-value store never holds a usable ticket.
//
// Only node built-ins and the chunked store's checks here, so this is tested
// on its own; the key-value store is Redis in production.
import { createHash, randomBytes } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { join } from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import {
  CHUNKED_UPLOAD_LIMITS,
  ChunkedUploadError,
  ChunkedUploadLimits,
  MOV_REFUSED_TEXT,
  SaveInput,
  StartInput,
  SUPPORTED_TYPES_TEXT,
  checkStartInput,
  sniffMedia,
} from './chunked.upload.store';

export interface TicketKv {
  set(key: string, value: string, ttlSeconds: number): Promise<unknown>;
  // atomic read-and-delete: two requests with one ticket cannot both get it
  getdel(key: string): Promise<string | null>;
  get(key: string): Promise<string | null>;
}

// An HTTP status for each refusal, so the endpoint can answer it as is
export class UploadTicketError extends ChunkedUploadError {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export const UPLOAD_TICKET_TTL_MS = 15 * 60 * 1000;
// records outlive the ticket by an hour, so a late or second request is told
// "expired" or "already used" instead of "not found"
const KEEP_SECONDS = 60 * 60;
const TICKET = /^[A-Za-z0-9_-]{43}$/;

interface TicketRecord {
  org: string;
  filename: string;
  mimeType: string;
  totalBytes: number;
  sha256: string;
  expiresAt: number;
}

const hashOf = (ticket: string) =>
  createHash('sha256').update(ticket).digest('hex');

export class UploadTickets {
  private limits: ChunkedUploadLimits;
  private now: () => number;
  private ttlMs: number;

  constructor(
    private kv: TicketKv,
    private tmpRoot: string,
    options: {
      limits?: Partial<ChunkedUploadLimits>;
      now?: () => number;
      ttlMs?: number;
    } = {}
  ) {
    this.limits = { ...CHUNKED_UPLOAD_LIMITS, ...(options.limits || {}) };
    this.now = options.now || Date.now;
    this.ttlMs = options.ttlMs || UPLOAD_TICKET_TTL_MS;
  }

  async issue(org: string, input: StartInput) {
    if (!org) {
      throw new UploadTicketError('Not authorized', 401);
    }
    const checked = checkStartInput(input, this.limits);
    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = this.now() + this.ttlMs;
    const record: TicketRecord = { org, ...checked, expiresAt };
    await this.kv.set(
      `uploadTicket:${hashOf(ticket)}`,
      JSON.stringify(record),
      Math.ceil(this.ttlMs / 1000) + KEEP_SECONDS
    );
    return {
      ticket,
      expiresAt: new Date(expiresAt).toISOString(),
      maxBytes: checked.totalBytes,
    };
  }

  // Redeems the ticket first (whatever happens next, it is spent), then
  // stores the body in a temporary file while counting and hashing it, checks
  // size, sha256 and the sniffed type, and only then hands it to save
  async receive<T>(
    ticket: string,
    body: Readable,
    declaredLength: number | undefined,
    save: (input: SaveInput & { org: string }) => Promise<T>
  ): Promise<T> {
    const key = TICKET.test(String(ticket || '')) ? hashOf(ticket) : '';
    const raw = key ? await this.kv.getdel(`uploadTicket:${key}`) : null;
    if (!raw) {
      const used = key ? await this.kv.get(`uploadTicketUsed:${key}`) : null;
      throw used
        ? new UploadTicketError(
            'This upload ticket was already used; ask for a new one',
            410
          )
        : new UploadTicketError(
            'Upload ticket not found; ask for a new one',
            404
          );
    }
    const record = JSON.parse(raw) as TicketRecord;
    await this.kv.set(
      `uploadTicketUsed:${key}`,
      '1',
      Math.ceil(this.ttlMs / 1000) + KEEP_SECONDS
    );
    if (record.expiresAt <= this.now()) {
      throw new UploadTicketError(
        'This upload ticket expired (tickets last 15 minutes); ask for a new one',
        410
      );
    }
    if (
      declaredLength !== undefined &&
      Number.isFinite(declaredLength) &&
      declaredLength !== record.totalBytes
    ) {
      throw new UploadTicketError(
        `The request body is ${declaredLength} bytes but the ticket is for ${record.totalBytes}; the ticket is spent, ask for a new one`,
        400
      );
    }

    const dir = await mkdtemp(join(this.tmpRoot, 'ticket-'));
    try {
      const file = join(dir, 'body');
      const hash = createHash('sha256');
      const headParts: Buffer[] = [];
      let headBytes = 0;
      let size = 0;
      const limit = record.totalBytes;
      await pipeline(
        body,
        new Transform({
          transform(chunk: Buffer, _enc, done) {
            size += chunk.length;
            if (size > limit) {
              return done(
                new UploadTicketError(
                  `The request body is larger than the ${limit} bytes the ticket is for; the ticket is spent, ask for a new one`,
                  400
                )
              );
            }
            hash.update(chunk);
            if (headBytes < 64) {
              headParts.push(chunk);
              headBytes += chunk.length;
            }
            done(null, chunk);
          },
        }),
        createWriteStream(file)
      );

      if (size !== limit) {
        throw new UploadTicketError(
          `Received ${size} bytes but the ticket is for ${limit}; the ticket is spent, ask for a new one`,
          400
        );
      }
      if (hash.digest('hex') !== record.sha256) {
        throw new UploadTicketError(
          'The sha256 of the received bytes does not match the one given for the ticket; the ticket is spent, ask for a new one',
          400
        );
      }
      const sniffed = sniffMedia(Buffer.concat(headParts).subarray(0, 64));
      if (sniffed === 'quicktime') {
        throw new UploadTicketError(MOV_REFUSED_TEXT, 415);
      }
      if (!sniffed) {
        throw new UploadTicketError(
          `The file content is not one of ${SUPPORTED_TYPES_TEXT}`,
          415
        );
      }
      if (sniffed.kind === 'image' && size > this.limits.maxImageBytes) {
        throw new UploadTicketError(
          `Images may be at most ${this.limits.maxImageBytes} bytes`,
          413
        );
      }

      return await save({
        stream: createReadStream(file),
        mime: sniffed.mime,
        ext: sniffed.ext,
        filename: record.filename,
        size,
        org: record.org,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
