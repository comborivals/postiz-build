import { createHash, randomBytes } from 'crypto';
import { mkdtemp, readdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { TicketKv, UploadTicketError, UploadTickets } from './upload.ticket';

class MemoryKv implements TicketKv {
  data = new Map<string, string>();
  async set(key: string, value: string) {
    this.data.set(key, value);
  }
  async getdel(key: string) {
    const v = this.data.get(key) ?? null;
    this.data.delete(key);
    return v;
  }
  async get(key: string) {
    return this.data.get(key) ?? null;
  }
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const png = (size: number) => Buffer.concat([PNG_MAGIC, randomBytes(size - 8)]);
const mp4 = (size: number) =>
  Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom', 'latin1'), randomBytes(size - 12)]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
// split like a network body
const bodyOf = (b: Buffer) => Readable.from([b.subarray(0, 7), b.subarray(7, 500), b.subarray(500)]);

const collect = async (stream: Readable) => {
  const parts: Buffer[] = [];
  for await (const p of stream) parts.push(p as Buffer);
  return Buffer.concat(parts);
};

describe('UploadTickets', () => {
  let tmp: string;
  let kv: MemoryKv;
  let now: number;
  let tickets: UploadTickets;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'ticket-spec-'));
    kv = new MemoryKv();
    now = 5_000_000;
    tickets = new UploadTickets(kv, tmp, { now: () => now, limits: { maxFileBytes: 50_000, maxImageBytes: 20_000 } });
  });

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  const issue = (org: string, file: Buffer, mimeType = 'video/mp4', filename = 'clip.mp4') =>
    tickets.issue(org, { filename, mimeType, totalBytes: file.length, sha256: sha(file) });

  const saver = () => {
    const calls: { org: string; mime: string; filename: string; bytes: Buffer }[] = [];
    const save = jest.fn(async (input: any) => {
      calls.push({ org: input.org, mime: input.mime, filename: input.filename, bytes: await collect(input.stream) });
      return { id: 'media-1', path: 'https://media/x.mp4', status: 'ready' };
    });
    return { save, calls };
  };

  it('stores the exact bytes in the issuing organization (happy path)', async () => {
    const file = mp4(3_000);
    const t = await issue('org-a', file);
    expect(t.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(t.maxBytes).toBe(3_000);
    // only the ticket's hash is stored
    expect([...kv.data.keys()].join()).not.toContain(t.ticket);

    const { save, calls } = saver();
    const result = await tickets.receive(t.ticket, bodyOf(file), file.length, save);
    expect(result).toEqual({ id: 'media-1', path: 'https://media/x.mp4', status: 'ready' });
    expect(calls[0]).toMatchObject({ org: 'org-a', mime: 'video/mp4', filename: 'clip.mp4' });
    expect(calls[0].bytes.equals(file)).toBe(true);
    // the temporary file is gone
    expect(await readdir(tmp)).toEqual([]);
  });

  it('works without a Content-Length (chunked request body)', async () => {
    const file = png(900);
    const t = await issue('org-a', file, 'image/png', 'a.png');
    const { save, calls } = saver();
    await tickets.receive(t.ticket, bodyOf(file), undefined, save);
    expect(calls[0].mime).toBe('image/png');
  });

  it('refuses an expired ticket', async () => {
    const file = mp4(1_000);
    const t = await issue('org-a', file);
    now += 15 * 60 * 1000 + 1;
    const { save } = saver();
    await expect(tickets.receive(t.ticket, bodyOf(file), file.length, save)).rejects.toMatchObject({
      status: 410,
      message: expect.stringMatching(/expired/),
    });
    expect(save).not.toHaveBeenCalled();
  });

  it('refuses a reused ticket, also after a failed first use', async () => {
    const file = mp4(1_000);
    const t = await issue('org-a', file);
    const { save } = saver();
    await tickets.receive(t.ticket, bodyOf(file), file.length, save);
    await expect(tickets.receive(t.ticket, bodyOf(file), file.length, save)).rejects.toMatchObject({
      status: 410,
      message: expect.stringMatching(/already used/),
    });
    expect(save).toHaveBeenCalledTimes(1);

    const t2 = await issue('org-a', file);
    await expect(tickets.receive(t2.ticket, bodyOf(mp4(1_000)), 1_000, save)).rejects.toThrow(/sha256/);
    await expect(tickets.receive(t2.ticket, bodyOf(file), file.length, save)).rejects.toThrow(/already used/);
  });

  it('lets only one of two simultaneous requests through', async () => {
    const file = mp4(1_000);
    const t = await issue('org-a', file);
    const { save } = saver();
    const results = await Promise.allSettled([
      tickets.receive(t.ticket, bodyOf(file), file.length, save),
      tickets.receive(t.ticket, bodyOf(file), file.length, save),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('refuses a wrong sha256', async () => {
    const file = mp4(2_000);
    const t = await tickets.issue('org-a', { filename: 'a.mp4', mimeType: 'video/mp4', totalBytes: 2_000, sha256: sha(mp4(2_000)) });
    const { save } = saver();
    await expect(tickets.receive(t.ticket, bodyOf(file), file.length, save)).rejects.toMatchObject({ status: 400 });
    expect(save).not.toHaveBeenCalled();
    expect(await readdir(tmp)).toEqual([]);
  });

  it('refuses the wrong type by its bytes, whatever was declared', async () => {
    const file = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(991)]);
    const t = await issue('org-a', file, 'video/mp4', 'innocent.mp4');
    const { save } = saver();
    await expect(tickets.receive(t.ticket, bodyOf(file), file.length, save)).rejects.toMatchObject({ status: 415 });
    expect(save).not.toHaveBeenCalled();

    await expect(
      tickets.issue('org-a', { filename: 'a.mov', mimeType: 'video/quicktime', totalBytes: 10, sha256: 'a'.repeat(64) })
    ).rejects.toThrow(/MP4/);
    await expect(
      tickets.issue('org-a', { filename: 'a.pdf', mimeType: 'application/pdf', totalBytes: 10, sha256: 'a'.repeat(64) })
    ).rejects.toThrow(/Unsupported/);
  });

  it("saves to the ticket's own organization only (tickets from another org)", async () => {
    const fileA = mp4(1_000);
    const fileB = mp4(1_200);
    const ta = await issue('org-a', fileA);
    const tb = await issue('org-b', fileB);
    const { save, calls } = saver();
    await tickets.receive(tb.ticket, bodyOf(fileB), fileB.length, save);
    await tickets.receive(ta.ticket, bodyOf(fileA), fileA.length, save);
    expect(calls.map((c) => c.org)).toEqual(['org-b', 'org-a']);
    // a ticket cannot be issued without an organization
    await expect(issue('', fileA)).rejects.toMatchObject({ status: 401 });
  });

  it('refuses unknown or malformed tickets', async () => {
    const { save } = saver();
    for (const bad of ['', 'x', '../etc/passwd', 'A'.repeat(43)]) {
      await expect(tickets.receive(bad, bodyOf(mp4(100)), 100, save)).rejects.toMatchObject({ status: 404 });
    }
  });

  it('refuses a body of the wrong size', async () => {
    const file = mp4(1_000);
    const { save } = saver();
    const t1 = await issue('org-a', file);
    await expect(tickets.receive(t1.ticket, bodyOf(file), 999, save)).rejects.toMatchObject({ status: 400 });
    const t2 = await issue('org-a', file);
    await expect(tickets.receive(t2.ticket, bodyOf(mp4(1_500)), undefined, save)).rejects.toThrow(/larger than/);
    const t3 = await issue('org-a', file);
    await expect(tickets.receive(t3.ticket, bodyOf(file.subarray(0, 800)), undefined, save)).rejects.toThrow(/Received 800/);
    expect(save).not.toHaveBeenCalled();
    expect(await readdir(tmp)).toEqual([]);
  });

  it('is an UploadTicketError with a status for every refusal', () => {
    expect(new UploadTicketError('x', 418).status).toBe(418);
  });
});
