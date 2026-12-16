import { createDecipheriv } from 'crypto';
import {
  SNAP_PART_SIZE,
  apiUrl,
  authorizeUrl,
  createMediaBody,
  encryptMedia,
  maxLengthFor,
  mediaKind,
  parseCreateMedia,
  parseDailyStats,
  parseMyProfile,
  parseSavedStoryId,
  parseToken,
  plainText,
  profileUrl,
  savedStoryBody,
  savedStoryTitle,
  settingsProblem,
  snapErrorFor,
  describeSnapFailure,
  redactSecrets,
  snapErrorMessage,
  spotlightBody,
  splitParts,
  statsQuery,
  storyBody,
  tokenRequestBody,
} from './snapchat.api';

describe('Snapchat OAuth', () => {
  it('builds the authorize URL with both scopes and the redirect', () => {
    const url = new URL(
      authorizeUrl({
        clientId: 'cid',
        redirectUri: 'https://social.example.com/integrations/social/snapchat',
        state: 'st',
      })
    );
    expect(url.origin + url.pathname).toBe(
      'https://accounts.snapchat.com/login/oauth2/authorize'
    );
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('cid');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://social.example.com/integrations/social/snapchat'
    );
    expect(url.searchParams.get('scope')).toBe(
      'snapchat-profile-api snapchat-marketing-api'
    );
    expect(url.searchParams.get('state')).toBe('st');
  });

  it('sends the code, or the refresh token, with the redirect every time', () => {
    const client = { id: 'cid', secret: 'sec' };
    const code = tokenRequestBody(
      { grant: 'code', code: 'abc', redirectUri: 'https://r' },
      client
    );
    expect(Object.fromEntries(code)).toEqual({
      client_id: 'cid',
      client_secret: 'sec',
      redirect_uri: 'https://r',
      grant_type: 'authorization_code',
      code: 'abc',
    });
    const refresh = tokenRequestBody(
      { grant: 'refresh', refreshToken: 'rt', redirectUri: 'https://r' },
      client
    );
    expect(refresh.get('grant_type')).toBe('refresh_token');
    expect(refresh.get('refresh_token')).toBe('rt');
    expect(refresh.get('redirect_uri')).toBe('https://r');
  });

  it('reads the token answer and refuses one without a token', () => {
    expect(
      parseToken({
        access_token: 'at',
        refresh_token: 'rt',
        expires_in: 3600,
        scope: 'snapchat-profile-api snapchat-marketing-api',
      })
    ).toEqual({
      accessToken: 'at',
      refreshToken: 'rt',
      expiresIn: 3600,
      scopes: ['snapchat-profile-api', 'snapchat-marketing-api'],
    });
    expect(() => parseToken({ error: 'invalid_grant' })).toThrow(
      /invalid_grant/
    );
  });

  it('reads my_profile', () => {
    expect(
      parseMyProfile({
        request_status: 'SUCCESS',
        public_profile: {
          id: 'p1',
          organization_id: 'o1',
          display_name: 'Combo Rival',
          snap_user_name: 'comborival',
          logo_urls: { original_logo_url: 'https://cf-st.sc-cdn.net/logo' },
        },
      })
    ).toEqual({
      id: 'p1',
      name: 'Combo Rival',
      username: 'comborival',
      picture: 'https://cf-st.sc-cdn.net/logo',
      organizationId: 'o1',
    });
    expect(() => parseMyProfile({ request_status: 'SUCCESS' })).toThrow(
      /Public Profile/
    );
    expect(profileUrl('combo rival')).toBe(
      'https://www.snapchat.com/add/combo%20rival'
    );
  });
});

describe('Snapchat media upload', () => {
  it('encrypts with AES-256-CBC so the key and iv decrypt it back', () => {
    const data = Buffer.from('a video file, more or less'.repeat(100));
    const { encrypted, key, iv } = encryptMedia(data);
    expect(Buffer.from(key, 'base64')).toHaveLength(32);
    expect(Buffer.from(iv, 'base64')).toHaveLength(16);
    expect(encrypted.equals(data)).toBe(false);
    // PKCS#7: always padded to the next 16-byte block
    expect(encrypted.length).toBe(Math.floor(data.length / 16) * 16 + 16);
    const decipher = createDecipheriv(
      'aes-256-cbc',
      Buffer.from(key, 'base64'),
      Buffer.from(iv, 'base64')
    );
    expect(
      Buffer.concat([decipher.update(encrypted), decipher.final()]).equals(data)
    ).toBe(true);
  });

  it('splits into 32 MB parts that join back to the same bytes', () => {
    expect(SNAP_PART_SIZE).toBe(32 * 1024 * 1024);
    const data = Buffer.alloc(25, 7);
    const parts = splitParts(data, 10);
    expect(parts.map((p) => p.length)).toEqual([10, 10, 5]);
    expect(Buffer.concat(parts).equals(data)).toBe(true);
    expect(splitParts(Buffer.alloc(0))).toEqual([]);
    expect(splitParts(Buffer.alloc(3))).toHaveLength(1);
  });

  it('tells videos from images', () => {
    expect(mediaKind('uploads/a/b.mp4')).toBe('VIDEO');
    expect(mediaKind('https://x.test/clip.MP4?sig=1')).toBe('VIDEO');
    expect(mediaKind('uploads/a/b.png')).toBe('IMAGE');
    expect(mediaKind('uploads/a/b.jpg')).toBe('IMAGE');
  });

  it('builds the create-media body and reads its answer', () => {
    expect(
      createMediaBody({ type: 'VIDEO', name: 'n', key: 'k', iv: 'i' })
    ).toEqual({ type: 'VIDEO', name: 'n', key: 'k', iv: 'i' });
    expect(
      parseCreateMedia({
        media_id: 'm1',
        add_path: '/us/v1/public_profiles/p/media/m1/multipart-upload',
        finalize_path: '/us/v1/public_profiles/p/media/m1/multipart-upload',
      })
    ).toEqual({
      mediaId: 'm1',
      addPath: '/us/v1/public_profiles/p/media/m1/multipart-upload',
      finalizePath: '/us/v1/public_profiles/p/media/m1/multipart-upload',
    });
    expect(() => parseCreateMedia({ media_id: 'm1' })).toThrow();
  });

  it('only calls upload paths on the Snap API host', () => {
    expect(apiUrl('/us/v1/x')).toBe('https://businessapi.snapchat.com/us/v1/x');
    expect(() => apiUrl('https://evil.test/x')).toThrow();
    expect(() => apiUrl('//evil.test/x')).toThrow();
  });
});

describe('Snapchat post bodies', () => {
  it('posts a Story with caption, length, link and sticker', () => {
    expect(
      storyBody(
        'm1',
        {
          story_ttl: 'ONE_WEEK',
          caption_position: 0.3,
          link: 'https://comborival.com',
          link_sticker_text: 'Play now',
          link_sticker_x: 0.5,
          link_sticker_y: 0.8,
        },
        'New season is live'
      )
    ).toEqual({
      media_id: 'm1',
      customized_ttl: { ttl: 'ONE_WEEK' },
      link: 'https://comborival.com',
      link_sticker_text: 'Play now',
      link_sticker_placement: { center_x: 0.5, center_y: 0.8 },
      captions: [{ text: 'New season is live', center_y: 0.3 }],
    });
  });

  it('leaves out what was not set on a Story', () => {
    expect(storyBody('m1', { story_ttl: 'ONE_DAY' }, '')).toEqual({
      media_id: 'm1',
    });
    // a sticker without a link is never sent
    expect(storyBody('m1', { link_sticker_text: 'x' }, '')).toEqual({
      media_id: 'm1',
    });
  });

  it('submits a Spotlight with description and locale', () => {
    expect(spotlightBody('m1', {}, 'Combo time #puzzle')).toEqual({
      media_id: 'm1',
      locale: 'en_US',
      description: 'Combo time #puzzle',
    });
    expect(
      spotlightBody('m1', { locale: 'ar_AE', link: 'https://comborival.com' }, '')
    ).toEqual({
      media_id: 'm1',
      locale: 'ar_AE',
      link: 'https://comborival.com',
    });
  });

  it('makes one Saved Story from every media, in order', () => {
    expect(savedStoryBody('Best combos', ['m1', 'm2'])).toEqual({
      saved_stories: [
        {
          title: 'Best combos',
          snap_sources: [{ media_id: 'm1' }, { media_id: 'm2' }],
        },
      ],
    });
    expect(
      parseSavedStoryId({ saved_stories: [{ saved_story: { id: 's1' } }] })
    ).toBe('s1');
    expect(parseSavedStoryId({})).toBeUndefined();
    expect(savedStoryTitle({}, 'x'.repeat(60))).toHaveLength(45);
    expect(savedStoryTitle({ saved_story_title: 'Title' }, 'text')).toBe('Title');
  });

  it('turns editor HTML into plain text', () => {
    expect(plainText('<p>Hello &amp; welcome</p><p>Line 2</p>')).toBe(
      'Hello & welcome\nLine 2'
    );
    expect(plainText('a<br/>b')).toBe('a\nb');
  });

  it('limits the text by post type', () => {
    expect(maxLengthFor({ post_type: 'spotlight' })).toBe(160);
    expect(maxLengthFor({ post_type: 'story' })).toBe(250);
    expect(maxLengthFor(undefined)).toBe(250);
  });
});

describe('Snapchat checks before upload', () => {
  const video = [{ path: 'uploads/a.mp4' }];
  const image = [{ path: 'uploads/a.png' }];

  it('accepts what Snap takes', () => {
    expect(settingsProblem({ post_type: 'story' }, 'hi', image)).toBeUndefined();
    expect(settingsProblem({ post_type: 'spotlight' }, 'hi', video)).toBeUndefined();
    expect(
      settingsProblem({ post_type: 'saved_story' }, 'My title', [...image, ...video])
    ).toBeUndefined();
  });

  it('refuses what Snap would refuse', () => {
    expect(settingsProblem({}, 'hi', [])).toMatch(/photo or a video/);
    expect(settingsProblem({ post_type: 'spotlight' }, '', image)).toMatch(
      /exactly one video/
    );
    expect(
      settingsProblem({ post_type: 'spotlight' }, '', [...video, ...video])
    ).toMatch(/exactly one video/);
    expect(
      settingsProblem({ post_type: 'spotlight' }, 'x'.repeat(161), video)
    ).toMatch(/160/);
    expect(settingsProblem({ post_type: 'story' }, 'x'.repeat(251), video)).toMatch(
      /250/
    );
    expect(settingsProblem({ post_type: 'saved_story' }, '', video)).toMatch(
      /title/
    );
    expect(settingsProblem({ link: 'comborival.com' }, '', video)).toMatch(
      /http/
    );
    expect(settingsProblem({ link_sticker_text: 'Play' }, '', video)).toMatch(
      /needs a link/
    );
    expect(
      settingsProblem(
        { link: 'https://a.b', link_sticker_text: 'x'.repeat(41) },
        '',
        video
      )
    ).toMatch(/40/);
    expect(settingsProblem({ caption_position: 1.5 }, '', video)).toMatch(
      /between 0 and 1/
    );
    expect(
      settingsProblem({ post_type: 'reel' as any }, '', video)
    ).toMatch(/Story, Spotlight or Saved Story/);
  });
});

describe('Snapchat answers', () => {
  it('reads error bodies', () => {
    expect(
      snapErrorMessage(
        JSON.stringify({
          request_status: 'ERROR',
          error_code: 'MEDIA_INVALID',
          display_message: 'The media is invalid',
        })
      )
    ).toBe('MEDIA_INVALID: The media is invalid');
    expect(snapErrorMessage('not json')).toBeUndefined();
    expect(snapErrorMessage('{}')).toBeUndefined();
  });

  it('names the HTTP status when Snap sends no details', () => {
    expect(snapErrorFor('', 403)).toEqual({
      type: 'bad-body',
      value: expect.stringContaining('HTTP 403'),
    });
    expect(snapErrorFor('', 403)!.value).toContain('allowlisted');
    expect(snapErrorFor('', 404)).toEqual({
      type: 'bad-body',
      value: 'Snapchat answered HTTP 404 with no details',
    });
    expect(snapErrorFor('', 500)).toEqual({
      type: 'retry',
      value: 'Snapchat answered HTTP 500 with no details',
    });
    expect(snapErrorFor('', 429)!.type).toBe('retry');
  });

  it('keeps the known Snap errors', () => {
    expect(snapErrorFor('', 401)!.type).toBe('refresh-token');
    expect(snapErrorFor('{"error":"invalid_token"}', 400)!.type).toBe(
      'refresh-token'
    );
    const denied = snapErrorFor(
      JSON.stringify({ error_code: 'AUTHORIZATION_PERMISSION_DENIED' }),
      403
    )!;
    expect(denied.type).toBe('bad-body');
    expect(denied.value).toContain('HTTP 403');
    expect(denied.value).toContain('not approved by Snap');
    expect(snapErrorFor('{"error_code":"MEDIA_EXPIRED"}', 400)!.type).toBe(
      'retry'
    );
    expect(
      snapErrorFor(
        JSON.stringify({ error_code: 'MEDIA_INVALID', display_message: 'Bad' }),
        400
      )
    ).toEqual({ type: 'bad-body', value: 'Snapchat (HTTP 400): MEDIA_INVALID: Bad' });
  });

  it('builds the stats query and sums daily stats', () => {
    const query = new URLSearchParams(
      statsQuery({
        assetType: 'PROFILE',
        fields: ['VIEWS'],
        start: new Date('2026-12-01T10:00:00Z'),
        end: new Date('2026-12-08T10:00:00Z'),
      })
    );
    expect(Object.fromEntries(query)).toEqual({
      assetType: 'PROFILE',
      fields: 'VIEWS',
      granularity: 'DAY',
      startTime: '2026-12-01T00:00:00Z',
      endTime: '2026-12-08T00:00:00Z',
    });

    expect(
      parseDailyStats({
        assets: [
          {
            asset_type: 'PROFILE',
            timeseries: [
              {
                start_time: '2026-12-01T00:00:00Z',
                fields: [
                  { field: { field_name: 'VIEWS' }, stats: [{ value: '10' }] },
                  {
                    field: { field_name: 'STORY_VIEWS', report_dimension: 'AGE' },
                    stats: [{ value: '2' }, { value: '3' }],
                  },
                ],
              },
              {
                start_time: '2026-12-02T00:00:00Z',
                fields: [{ field: { field_name: 'VIEWS' }, stats: [{ value: '4' }] }],
              },
            ],
          },
        ],
      })
    ).toEqual({
      VIEWS: [
        { date: '2026-12-01', total: '10' },
        { date: '2026-12-02', total: '4' },
      ],
      STORY_VIEWS: [{ date: '2026-12-01', total: '5' }],
    });
    expect(parseDailyStats({})).toEqual({});
  });
});

describe('describeSnapFailure', () => {
  it('names the endpoint, status, Snap error, request id and scopes', () => {
    const line = describeSnapFailure({
      method: 'GET',
      url: 'https://businessapi.snapchat.com/v1/public_profiles/my_profile',
      status: 403,
      statusText: 'Forbidden',
      headers: { 'x-request-id': 'abc-123', 'content-type': 'application/json' },
      body: JSON.stringify({
        request_status: 'ERROR',
        request_id: 'snap-req-9',
        error_code: 'AUTHORIZATION_PERMISSION_DENIED',
        display_message: 'not allowed',
      }),
      scopesRequested: ['snapchat-profile-api', 'snapchat-marketing-api'],
      scopesGranted: ['snapchat-marketing-api'],
    });
    expect(line).toContain('GET https://businessapi.snapchat.com/v1/public_profiles/my_profile');
    expect(line).toContain('HTTP 403 Forbidden');
    expect(line).toContain('AUTHORIZATION_PERMISSION_DENIED: not allowed');
    expect(line).toContain('snap-req-9');
    expect(line).toContain('x-request-id=abc-123');
    expect(line).toContain('scopes requested: snapchat-profile-api snapchat-marketing-api');
    expect(line).toContain('scopes granted: snapchat-marketing-api');
  });

  it('says the body was empty and never prints cookies, auth headers or tokens', () => {
    const line = describeSnapFailure({
      method: 'GET',
      url: 'https://businessapi.snapchat.com/v1/public_profiles/my_profile?x=1',
      status: 403,
      headers: {
        'set-cookie': 'sid=SECRETCOOKIE',
        authorization: 'Bearer SECRETTOKEN',
        'www-authenticate': 'Bearer error="insufficient_scope", token=SECRETTOKEN2',
      },
      body: '',
    });
    expect(line).toContain('body: (empty)');
    expect(line).toContain('snap error: none in body');
    expect(line).toContain('scopes granted: not reported by Snap');
    expect(line).toContain('insufficient_scope');
    expect(line).not.toContain('SECRET');
    expect(line).not.toContain('?x=1');
  });

  it('redacts tokens and secrets inside a body', () => {
    const text = redactSecrets(
      '{"access_token":"AAA","refresh_token":"BBB","client_secret":"CCC","ok":1} Bearer DDD'
    );
    expect(text).not.toMatch(/AAA|BBB|CCC|DDD/);
    expect(text).toContain('"ok":1');
  });

  it('cuts a long body', () => {
    const line = describeSnapFailure({
      method: 'GET',
      url: 'https://x',
      status: 500,
      body: 'a'.repeat(3000),
    });
    expect(line).toContain('[1000 more chars]');
  });
});
