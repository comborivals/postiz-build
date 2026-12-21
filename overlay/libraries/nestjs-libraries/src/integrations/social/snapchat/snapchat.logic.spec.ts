import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import {
  checkSnapchatMedia,
  encryptionFields,
  newEncryption,
  nextCreateRequest,
  parsePostId,
  partRanges,
  releaseOf,
  SnapchatPartEncryptor,
  SnapchatPendingData,
  snapError,
  statsByDay,
  statsDate,
  totalSteps,
  UPLOAD_MAX_BYTES,
  UPLOAD_PART_SIZE,
} from './snapchat.logic';

const pending = (over: Partial<SnapchatPendingData> = {}): SnapchatPendingData => ({
  postType: 'story',
  profileId: 'p1',
  username: 'brand',
  mediaIds: ['m1', 'm2', 'm3'],
  done: 0,
  ...over,
});

describe('checkSnapchatMedia', () => {
  it('needs media', () => {
    expect(checkSnapchatMedia([], { type: 'story' })).toMatch(/at least one/);
  });

  it('accepts photos and videos in a story', () => {
    expect(
      checkSnapchatMedia([{ path: 'a.jpg' }, { path: 'b.mp4' }, { path: 'c.PNG' }], { type: 'story' })
    ).toBe(true);
  });

  it('defaults to a story', () => {
    expect(checkSnapchatMedia([{ path: 'a.jpg' }], {})).toBe(true);
  });

  it('refuses other formats', () => {
    expect(checkSnapchatMedia([{ path: 'a.gif' }], { type: 'story' })).toMatch(/\.mp4/);
    expect(checkSnapchatMedia([{ path: 'a.mov' }], { type: 'story' })).toMatch(/\.mp4/);
  });

  it('needs exactly one video for a spotlight', () => {
    expect(checkSnapchatMedia([{ path: 'a.mp4' }], { type: 'spotlight' })).toBe(true);
    expect(checkSnapchatMedia([{ path: 'a.jpg' }], { type: 'spotlight' })).toMatch(/exactly one/);
    expect(
      checkSnapchatMedia([{ path: 'a.mp4' }, { path: 'b.mp4' }], { type: 'spotlight' })
    ).toMatch(/exactly one/);
  });

  it('needs a title of up to 45 characters for a saved story', () => {
    const media = [{ path: 'a.jpg' }, { path: 'b.mp4' }];
    expect(checkSnapchatMedia(media, { type: 'saved_story' })).toMatch(/title/);
    expect(checkSnapchatMedia(media, { type: 'saved_story', title: '  ' })).toMatch(/title/);
    expect(checkSnapchatMedia(media, { type: 'saved_story', title: 'x'.repeat(46) })).toMatch(/45/);
    expect(checkSnapchatMedia(media, { type: 'saved_story', title: 'Launch' })).toBe(true);
  });

  it('caps the number of snaps', () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ path: `${i}.jpg` }));
    expect(checkSnapchatMedia(many, { type: 'story' })).toMatch(/up to 20/);
  });

  it('reads extensions before a query string', () => {
    expect(checkSnapchatMedia([{ path: 'https://x/a.mp4?sig=1' }], { type: 'spotlight' })).toBe(true);
  });
});

describe('partRanges', () => {
  it('splits into 30 MiB parts', () => {
    const size = UPLOAD_PART_SIZE * 2 + 5;
    expect(partRanges(size)).toEqual([
      { start: 0, end: UPLOAD_PART_SIZE - 1 },
      { start: UPLOAD_PART_SIZE, end: UPLOAD_PART_SIZE * 2 - 1 },
      { start: UPLOAD_PART_SIZE * 2, end: size - 1 },
    ]);
  });

  it('keeps 1 GB within 35 parts', () => {
    expect(partRanges(UPLOAD_MAX_BYTES).length).toBeLessThanOrEqual(35);
  });

  it('refuses empty and too large media', () => {
    expect(() => partRanges(0)).toThrow();
    expect(() => partRanges(UPLOAD_MAX_BYTES + 1)).toThrow(/1 GB/);
  });
});

describe('SnapchatPartEncryptor', () => {
  // small parts that are a multiple of 16, as the real 30 MiB ones are
  const chunked = (data: Buffer, partSize: number) => {
    const enc = newEncryption();
    const encryptor = new SnapchatPartEncryptor(enc);
    const parts: Buffer[] = [];
    for (let start = 0; start < data.length; start += partSize) {
      const end = Math.min(start + partSize, data.length);
      parts.push(encryptor.part(data.subarray(start, end), end === data.length));
    }
    return { enc, parts };
  };

  it.each([1, 15, 16, 17, 64, 1000, 4096])('matches one-shot openssl-style encryption (%i bytes)', (n) => {
    const data = randomBytes(n);
    const { enc, parts } = chunked(data, 64);

    const oneShot = createCipheriv('aes-256-cbc', enc.key, enc.iv);
    const expected = Buffer.concat([oneShot.update(data), oneShot.final()]);
    expect(Buffer.concat(parts).equals(expected)).toBe(true);

    const decipher = createDecipheriv('aes-256-cbc', enc.key, enc.iv);
    const back = Buffer.concat([decipher.update(Buffer.concat(parts)), decipher.final()]);
    expect(back.equals(data)).toBe(true);
  });

  it('keeps each encrypted part the size of its plaintext part, the last one padded', () => {
    const data = randomBytes(64 * 3 + 10);
    const { parts } = chunked(data, 64);
    expect(parts.map((p) => p.length)).toEqual([64, 64, 64, 16]);
  });

  it('sends the raw key and iv base64 encoded', () => {
    const enc = newEncryption();
    const fields = encryptionFields(enc);
    expect(Buffer.from(fields.key, 'base64').length).toBe(32);
    expect(Buffer.from(fields.iv, 'base64').length).toBe(16);
    expect(Buffer.from(fields.key, 'base64').equals(enc.key)).toBe(true);
  });
});

describe('nextCreateRequest', () => {
  it('posts one story snap per step, in order', () => {
    expect(nextCreateRequest(pending())).toEqual({
      path: '/v1/public_profiles/p1/stories',
      body: { media_id: 'm1' },
    });
    expect(nextCreateRequest(pending({ done: 2 })).body).toEqual({ media_id: 'm3' });
    expect(totalSteps(pending())).toBe(3);
  });

  it('builds a spotlight', () => {
    const data = pending({
      postType: 'spotlight',
      mediaIds: ['v1'],
      description: `  hello #world ${'x'.repeat(200)}`,
      locale: 'fr_FR',
      skipSaveToProfile: true,
    });
    const request = nextCreateRequest(data);
    expect(request.path).toBe('/v1/public_profiles/p1/spotlights');
    expect(request.body.media_id).toBe('v1');
    expect(request.body.locale).toBe('fr_FR');
    expect(request.body.skip_save_to_profile).toBe(true);
    expect(request.body.description.startsWith('hello #world')).toBe(true);
    expect(request.body.description.length).toBe(160);
    expect(totalSteps(data)).toBe(1);
  });

  it('leaves an empty spotlight description out and defaults the locale', () => {
    const body = nextCreateRequest(pending({ postType: 'spotlight', mediaIds: ['v1'], description: ' ' })).body;
    expect(body).toEqual({ media_id: 'v1', locale: 'en_US', skip_save_to_profile: false });
  });

  it('builds one saved story with every snap in order', () => {
    const data = pending({ postType: 'saved_story', title: ' Launch day ' });
    expect(nextCreateRequest(data)).toEqual({
      path: '/v1/public_profiles/p1/saved_stories',
      body: {
        saved_stories: [
          {
            title: 'Launch day',
            snap_sources: [{ media_id: 'm1' }, { media_id: 'm2' }, { media_id: 'm3' }],
          },
        ],
      },
    });
    expect(totalSteps(data)).toBe(1);
  });

  it('escapes the profile id in the path', () => {
    expect(nextCreateRequest(pending({ profileId: 'a/b' })).path).toBe('/v1/public_profiles/a%2Fb/stories');
  });
});

describe('snapError', () => {
  it('passes a success', () => {
    expect(snapError({ request_status: 'SUCCESS' })).toBeUndefined();
    expect(snapError(undefined)).toBeUndefined();
  });

  it('prefers the display message', () => {
    expect(
      snapError({ request_status: 'ERROR', display_message: 'Video too short', debug_message: 'dbg' })
    ).toBe('Video too short');
  });

  it('finds a failed sub request', () => {
    expect(
      snapError({
        request_status: 'PARTIAL',
        saved_stories: [{ sub_request_status: 'ERROR', sub_request_error_reason: 'bad source' }],
      })
    ).toBe('bad source');
  });
});

describe('release ids', () => {
  it('links a spotlight', () => {
    expect(releaseOf(pending({ postType: 'spotlight', spotlightId: 'W7_x' }))).toEqual({
      postId: 'spotlight:W7_x',
      releaseURL: 'https://www.snapchat.com/spotlight/W7_x',
    });
  });

  it('links stories and saved stories to the profile', () => {
    expect(releaseOf(pending())).toEqual({
      postId: 'story:m1',
      releaseURL: 'https://www.snapchat.com/add/brand',
    });
    expect(releaseOf(pending({ postType: 'saved_story', savedStoryId: 's1' })).postId).toBe('saved_story:s1');
  });

  it('parses them back', () => {
    expect(parsePostId('spotlight:W7_x:y')).toEqual({ type: 'spotlight', id: 'W7_x:y' });
    expect(parsePostId('saved_story:s1')).toEqual({ type: 'saved_story', id: 's1' });
    expect(parsePostId('other:1')).toBeUndefined();
    expect(parsePostId('nocolon')).toBeUndefined();
    expect(parsePostId('story:')).toBeUndefined();
  });
});

describe('stats', () => {
  const json = {
    assets: [
      {
        timeseries: [
          {
            start_time: '2026-12-01T00:00:00Z',
            fields: [
              { field: { field_name: 'VIEWS' }, stats: [{ value: '10' }] },
              { field: { field_name: 'SHARES' }, stats: [{ value: '2' }] },
            ],
          },
          {
            start_time: '2026-11-30T00:00:00Z',
            fields: [{ field: { field_name: 'VIEWS' }, stats: [{ value: '5' }] }],
          },
        ],
      },
    ],
  };

  it('sums a field per day, oldest first', () => {
    expect(statsByDay(json, 'VIEWS')).toEqual([
      { date: '2026-11-30', total: '5' },
      { date: '2026-12-01', total: '10' },
    ]);
    expect(statsByDay(json, 'MISSING')).toEqual([]);
  });

  it('formats dates as Snap wants them', () => {
    expect(statsDate(new Date('2026-12-21T15:04:05Z'))).toBe('2026-12-21T00:00:00');
  });
});
