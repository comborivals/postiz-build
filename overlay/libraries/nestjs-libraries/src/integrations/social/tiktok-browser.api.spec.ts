import {
  CHECK_TIMEOUT,
  CONNECT_TIMEOUT,
  EARLIER_BEING_PUBLISHED,
  EARLIER_MAY_BE_LIVE,
  MAY_BE_LIVE,
  SEND_WINDOW,
  NOTHING_SENT,
  NOT_TAKEN,
  STOPPED,
  PosterDeps,
  checkLogin,
  connectAccount,
  jobBody,
  jobStatus,
  plainCaption,
  posterConfig,
  sendJob,
  videoProblem,
} from './tiktok-browser.api';

const BASE = 'http://poster.internal:8080';
const env = { TIKTOK_POSTER_URL: `${BASE}/`, TIKTOK_POSTER_TOKEN: 'secret-token' };
const link = 'https://www.tiktok.com/@combo/video/7300000000000000001';
const LOGIN = 'https://login.example.invalid';

// 'down': refused, so nothing arrived. 'lost': sent, and no answer came back
type Answer = [number, any?] | 'down' | 'noname' | 'lost';
type Call = { method: string; url: string; init: any };

// A service that gives the listed answers in order, per method
function service(answers: { GET?: Answer[]; POST?: Answer[] }) {
  const calls: Call[] = [];
  const queue: Record<string, Answer[]> = {
    GET: [...(answers.GET || [])],
    POST: [...(answers.POST || [])],
  };
  let clock = 0;
  const deps: PosterDeps = {
    env: { ...env, TIKTOK_LOGIN_URL: LOGIN },
    now: () => clock,
    wait: async (ms) => {
      clock += ms;
    },
    log: () => {},
    fetch: (async (url: string, init: any) => {
      const method = init.method || 'GET';
      calls.push({ method, url, init });
      const list = queue[method];
      const next = list.length > 1 ? list.shift()! : list[0];
      if (!next || next === 'down' || next === 'noname' || next === 'lost') {
        const code = next === 'noname' ? 'ENOTFOUND' : next === 'lost' ? 'ECONNRESET' : 'ECONNREFUSED';
        // the shape of undici's errors; several addresses give a list
        throw new TypeError('fetch failed', {
          cause: next === 'down' ? { errors: [{ code }, { code }] } : { code },
        });
      }
      return new Response(
        typeof next[1] === 'string' ? next[1] : JSON.stringify(next[1] ?? {}),
        { status: next[0] }
      );
    }) as any,
  };
  return {
    deps,
    calls,
    posts: () => calls.filter((c) => c.method === 'POST'),
    elapsed: () => clock,
  };
}

const job = (state: string, extra: object = {}): Answer => [
  200,
  { id: 'p1', state, link: null, reason: null, ...extra },
];
const unknownId: Answer = [404, { error: 'unknown id' }];
const body = jobBody('p1', 'https://social-media.comborival.com/a.mp4', 'hi', {});

describe('TikTok (browser) configuration', () => {
  it('needs both the address and the token', () => {
    expect(posterConfig(env)).toEqual({ url: BASE, token: 'secret-token' });
    expect(posterConfig({ TIKTOK_POSTER_URL: BASE })).toBeUndefined();
    expect(posterConfig({ TIKTOK_POSTER_TOKEN: 't' })).toBeUndefined();
    expect(posterConfig({})).toBeUndefined();
  });
});

describe('TikTok (browser) caption', () => {
  it('turns editor HTML into text and keeps lines, emoji, Arabic and hashtags', () => {
    expect(
      plainCaption('<p>سباق 🎮 👍🏽</p><p></p><p>Line <strong>two</strong> #blockpuzzle #fyp </p>')
    ).toBe('سباق 🎮 👍🏽\n\nLine two #blockpuzzle #fyp');
    expect(plainCaption('<ul><li><p>one</p></li><li><p>two</p></li></ul>')).toBe('- one\n- two');
  });

  // what was typed, as the editor stores it
  it.each([
    ['&', '<p>&amp;</p>'],
    ['&amp;', '<p>&amp;amp;</p>'],
    ['<3', '<p>&lt;3</p>'],
    ['A < B > C', '<p>A &lt; B &gt; C</p>'],
    ['R&D', '<p>R&amp;D</p>'],
    ['"a" \'b\'', '<p>&quot;a&quot; &#39;b&#x27;</p>'],
    ['<b>', '<p>&lt;b&gt;</p>'],
    ['a b', '<p>a&nbsp;b</p>'],
    ['a\nb', '<p>a<br>b</p>'],
    ['a\nb', '<p>a</p>\n<p>b</p>'],
  ])('reads %j from editor HTML', (typed, html) => {
    expect(plainCaption(html)).toBe(typed);
  });

  // Upstream's sanitiser leaves these escaped when there is no <p>
  it('decodes text that has only <br> or inline tags', () => {
    expect(plainCaption('R&amp;D &lt;3<br>A &lt; B')).toBe('R&D <3\nA < B');
    expect(plainCaption('R&D <3<br/><strong>سباق</strong> 🎮')).toBe('R&D <3\nسباق 🎮');
  });

  // The dashboard and the public API sanitise on save: text holding a "<" is
  // stored escaped, even when no tag is left in it
  it.each([
    ['I &lt;3 puzzles &amp; races', 'I <3 puzzles & races'],
    ['A big win &amp; more', 'A big win & more'],
    ['A &lt; B\nR&amp;D #x', 'A < B\nR&D #x'],
    ['&lt;3&nbsp;you', '<3 you'],
    // accepted: a typed "&amp;" in text with no "<" reads as "&"
    ['salt &amp; pepper', 'salt & pepper'],
  ])('decodes stored text without tags: %j', (stored, caption) => {
    expect(plainCaption(stored)).toBe(caption);
  });

  // without a "<" the sanitiser leaves the text as typed
  it.each(['&', 'R&D', 'a > b', '"a" \'b\'', 'سباق 🎮\nكلمة 👍🏽 #x'])(
    'leaves other stored text as it is: %j',
    (text) => {
      expect(plainCaption(text)).toBe(text);
    }
  );

  it('breaks the line at a <br> with attributes', () => {
    expect(plainCaption('<p>a<br class="x">b<br class="y" />c</p>')).toBe('a\nb\nc');
  });

  it.each([
    ['<a href="https://example.com/x?a=1&amp;b=2">our game</a>', 'our game (https://example.com/x?a=1&b=2)'],
    ['<a target="_blank" href="https://example.com">example.com</a>', 'example.com'],
    ['<a href="https://example.com/">https://example.com</a>', 'https://example.com'],
    ['<a href="https://example.com/a?b=1&amp;c=2">see https://example.com/a?b=1&amp;c=2</a>', 'see https://example.com/a?b=1&c=2'],
    ['<a href="mailto:hi@example.com">write to us</a>', 'write to us (hi@example.com)'],
    ['<a href="https://example.com"></a>', 'https://example.com'],
    ['<a href="#top">up</a>', 'up'],
  ])('keeps a link: %s', (link, caption) => {
    expect(plainCaption(`<p>${link}</p>`)).toBe(caption);
  });
});

describe('TikTok (browser) job', () => {
  it('is always for everyone, with the three switches and their defaults', () => {
    expect(body).toEqual({
      id: 'p1',
      videoUrl: 'https://social-media.comborival.com/a.mp4',
      caption: 'hi',
      settings: { visibility: 'everyone', allowComments: true, aiLabel: false, yourBrand: false },
    });
    expect(
      jobBody('p1', 'u', '', {
        allow_comments: false,
        ai_label: true,
        your_brand: true,
        visibility: 'only_you',
      } as any).settings
    ).toEqual({ visibility: 'everyone', allowComments: false, aiLabel: true, yourBrand: true });
  });

  it('takes exactly one MP4 video', () => {
    expect(videoProblem([{ path: 'https://x/a.mp4' }])).toBeUndefined();
    expect(videoProblem([{ path: 'https://x/a.MP4?v=1' }])).toBeUndefined();
    expect(videoProblem([])).toBeDefined();
    expect(videoProblem(undefined)).toBeDefined();
    expect(videoProblem([{ path: 'a.mp4' }, { path: 'b.mp4' }])).toBeDefined();
    expect(videoProblem([{ path: 'a.mov' }])).toBeDefined();
    expect(videoProblem([{ path: 'a.png' }])).toBeDefined();
  });
});

// the time limits of the calls made while run() runs
async function limits(run: () => Promise<unknown>) {
  const seen: number[] = [];
  const real = AbortSignal.timeout;
  AbortSignal.timeout = (ms: number) => {
    seen.push(ms);
    return real.call(AbortSignal, ms);
  };
  try {
    await run();
  } finally {
    AbortSignal.timeout = real;
  }
  return seen;
}

describe('TikTok (browser) connect', () => {
  it('returns the account when the login is good', async () => {
    const s = service({ GET: [[200, { state: 'ok', account: 'combo' }]] });
    expect(await connectAccount(s.deps)).toEqual({ account: 'combo' });
    expect(s.calls[0].url).toBe(`${BASE}/v1/session`);
    expect(s.calls[0].init.headers.Authorization).toBe('Bearer secret-token');
    expect(s.calls[0].init.redirect).toBe('error');
  });

  it('gives up before nginx does, and the daily check later', async () => {
    const ok: Answer = [200, { state: 'ok', account: 'combo' }];
    expect(await limits(() => connectAccount(service({ GET: [ok] }).deps))).toEqual([CONNECT_TIMEOUT]);
    expect(await limits(() => checkLogin(service({ GET: [ok] }).deps))).toEqual([CHECK_TIMEOUT]);
    expect(CONNECT_TIMEOUT).toBeLessThanOrEqual(55_000);
    expect(CHECK_TIMEOUT).toBe(75_000);
  });

  it.each(['logged_out', 'challenge', 'wrong_account', 'page_changed'])(
    'says first where to log in when the state is %s',
    async (state) => {
      const s = service({ GET: [[200, { state, reason: 'because' }]] });
      const { error } = (await connectAccount(s.deps)) as { error: string };
      expect(error.startsWith(`Log in at ${LOGIN}`)).toBe(true);
      expect(error.length).toBeLessThan(100);
    }
  );

  it('names the login page without an address when none is set', async () => {
    const s = service({ GET: [[200, { state: 'logged_out' }]] });
    const { error } = (await connectAccount({ ...s.deps, env })) as { error: string };
    expect(error).toContain("poster's login page");
    expect(error).not.toContain('http');
  });

  it.each<[string, Answer, string]>([
    ['busy', [409, { error: 'busy' }], 'TikTok browser busy'],
    ['no answer', 'down', 'TikTok service did not answer'],
    ['a server error', [500], 'TikTok service error (500)'],
    ['a refused token', [401, { error: 'no secret-token' }], 'TikTok service error (401)'],
    ['ok without an account', [200, { state: 'ok' }], 'TikTok service error (200)'],
    ['something else', [200, '<html>'], 'TikTok service error (200)'],
  ])('is short on %s, without the token', async (_, answer, start) => {
    const { error } = (await connectAccount(service({ GET: [answer] }).deps)) as { error: string };
    expect(error.startsWith(start)).toBe(true);
    expect(error.length).toBeLessThan(80);
    expect(error).not.toContain('secret-token');
  });

  it('says it is not set up without the variables', async () => {
    const s = service({});
    const answer = await connectAccount({ ...s.deps, env: {} });
    expect((answer as any).error).toContain('TIKTOK_POSTER_URL');
    expect(s.calls).toHaveLength(0);
  });
});

describe('TikTok (browser) daily login check', () => {
  it.each<[string, Answer]>([
    ['ok', [200, { state: 'ok', account: 'combo' }]],
    ['busy', [409, { error: 'busy' }]],
    ['no answer', 'down'],
    ['a server error', [503]],
    ['a refused token', [401]],
    ['a state it does not know', [200, { state: 'new_thing' }]],
  ])('keeps the channel on %s', async (_, answer) => {
    expect(await checkLogin(service({ GET: [answer] }).deps)).toBeUndefined();
  });

  it.each(['logged_out', 'challenge', 'wrong_account', 'page_changed'])(
    'reports %s with its reason',
    async (state) => {
      const s = service({ GET: [[200, { state, reason: 'because' }]] });
      const problem = await checkLogin(s.deps);
      expect(problem).toContain('because');
      expect(problem).toContain(LOGIN);
    }
  );

  it('logs when there is no answer, without the token', async () => {
    const lines: string[] = [];
    await checkLogin({ ...service({ GET: ['down'] }).deps, log: (l) => lines.push(l) });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('secret-token');
  });
});

describe('TikTok (browser) sending', () => {
  const send = (s: ReturnType<typeof service>) => sendJob(body, 'combo', s.deps);
  const live = { postId: '7300000000000000001', releaseURL: link };

  it.each([202, 200])('waits for the result after a %i', async (status) => {
    const s = service({ GET: [unknownId], POST: [[status]] });
    expect(await send(s)).toEqual({ kind: 'pending' });
    expect(s.posts()).toHaveLength(1);
    expect(s.posts()[0].url).toBe(`${BASE}/v1/posts`);
    expect(JSON.parse(s.posts()[0].init.body)).toEqual(body);
    expect(s.calls[0].url).toBe(`${BASE}/v1/posts/p1`);
  });

  it.each(['queued', 'running', 'failed', 'needs_login'])(
    'sends again an id that is %s',
    async (state) => {
      const s = service({ GET: [job(state)], POST: [[200]] });
      expect(await send(s)).toEqual({ kind: 'pending' });
    }
  );

  // A repeating or re-scheduled post keeps its id: the service would answer
  // with the first publication, which must not read as a new success
  it('keeps the link of an id that was already published, without sending', async () => {
    const s = service({ GET: [job('published', { link })], POST: [[200]] });
    const result = await send(s);
    expect(result).toMatchObject({ kind: 'live', ...live });
    expect((result as any).message).toContain(link);
    expect((result as any).message).toContain('duplicate');
    expect(s.posts()).toHaveLength(0);
  });

  it('uses the profile when a published job has no link', async () => {
    const result = await send(service({ GET: [job('published')] }));
    expect(result).toMatchObject({
      kind: 'live',
      postId: 'missing',
      releaseURL: 'https://www.tiktok.com/@combo',
    });
  });

  it('warns about an id that may be live, without sending or advising a copy', async () => {
    const s = service({ GET: [job('unknown')], POST: [[200]] });
    const result = await send(s);
    expect((result as any).message).toContain(MAY_BE_LIVE);
    expect((result as any).message).not.toMatch(/duplicate/i);
    expect(s.posts()).toHaveLength(0);
  });

  // Edited while it is being published: the service answers 409
  it.each(['queued', 'running'])(
    'says an earlier version is being published when the job is %s',
    async (state) => {
      const result = await send(service({ GET: [job(state)], POST: [[409]] }));
      expect(result).toEqual({ kind: 'reject', message: EARLIER_BEING_PUBLISHED });
      expect(EARLIER_BEING_PUBLISHED).not.toMatch(/duplicate/i);
    }
  );

  it.each<[string, Answer]>([
    ['unknown', job('unknown')],
    ['failed after Publish', job('failed')],
    ['not readable', [500]],
    ['gone', unknownId],
  ])('on a 409 says it may be live when the looked-up job is %s', async (_, after) => {
    const s = service({ GET: [unknownId, after], POST: [[409]] });
    const result = await send(s);
    expect(result).toEqual({ kind: 'reject', message: EARLIER_MAY_BE_LIVE });
    expect(EARLIER_MAY_BE_LIVE).not.toMatch(/duplicate/i);
    expect(s.calls.filter((c) => c.method === 'GET')).toHaveLength(2);
  });

  it('on a 409 looks the state up again when it was failed', async () => {
    const s = service({ GET: [job('failed'), job('running')], POST: [[409]] });
    expect(await send(s)).toEqual({ kind: 'reject', message: EARLIER_BEING_PUBLISHED });
  });

  it('on a 409 for a published job keeps its link and offers a copy', async () => {
    const s = service({ GET: [unknownId, job('published', { link })], POST: [[409]] });
    const result = await send(s);
    expect(result).toMatchObject({ kind: 'live', ...live });
    expect((result as any).message).toContain('already live');
    expect((result as any).message).toMatch(/duplicate the post/i);
  });

  it('names the field on a 400, without the token', async () => {
    const s = service({ GET: [unknownId], POST: [[400, { error: 'videoUrl secret-token' }]] });
    const result = await send(s);
    expect(result.kind).toBe('reject');
    expect((result as any).message).toContain('videoUrl');
    expect(JSON.stringify(result)).not.toContain('secret-token');
  });

  // a restart of the service takes a minute or two
  it.each<[string, Answer[], Answer[]]>([
    ['refused', [...Array(8).fill('down'), unknownId], [[202]]],
    ['not found by name', [...Array(8).fill('noname'), unknownId], [[202]]],
    ['not ready', [unknownId], [...Array(8).fill([503]), [202]]],
  ])('keeps trying while the service is %s', async (_, GET, POST) => {
    const s = service({ GET, POST });
    expect(await send(s)).toEqual({ kind: 'pending' });
    expect(s.elapsed()).toBeGreaterThanOrEqual(2 * 60_000);
  });

  it.each<[string, Answer[], Answer[]]>([
    ['refused', ['down'], []],
    ['not found by name', ['noname'], []],
    ['silent on looking up', ['lost'], []],
    ['refusing the connection on sending', [unknownId], ['down']],
  ])('after 5 minutes of a service %s says nothing was sent', async (_, GET, POST) => {
    const s = service({ GET, POST });
    expect(await send(s)).toEqual({ kind: 'reject', message: NOTHING_SENT });
    expect(s.elapsed()).toBeGreaterThanOrEqual(SEND_WINDOW - 20_000);
    expect(s.elapsed()).toBeLessThanOrEqual(SEND_WINDOW);
    const gap = SEND_WINDOW / s.calls.filter((c) => c.method === 'GET').length;
    expect(gap).toBeGreaterThanOrEqual(15_000);
    expect(gap).toBeLessThanOrEqual(21_000);
  });

  it.each<[string, Answer[], Answer[]]>([
    ['on sending', [unknownId], [[503, { error: 'posting not ready' }]]],
    ['on looking up', [[503]], []],
  ])('after 5 minutes of 503 %s says it could not take the post', async (_, GET, POST) => {
    const s = service({ GET, POST });
    expect(await send(s)).toEqual({ kind: 'reject', message: NOT_TAKEN });
    expect(s.elapsed()).toBeGreaterThanOrEqual(SEND_WINDOW - 20_000);
    expect(NOT_TAKEN).toContain('could not take the post');
  });

  it('says the service did not answer when it was not 503 all along', async () => {
    const s = service({ GET: ['down', unknownId], POST: [[503]] });
    expect(await send(s)).toEqual({ kind: 'reject', message: NOTHING_SENT });
  });

  it('follows the job when the answer to sending was lost', async () => {
    const s = service({ GET: [unknownId, job('running')], POST: ['lost', [200]] });
    expect(await send(s)).toEqual({ kind: 'pending' });
  });

  it('follows its own lost request that is published by now', async () => {
    const s = service({ GET: [unknownId, job('published', { link })], POST: ['lost', [200]] });
    expect(await send(s)).toEqual({ kind: 'pending' });
  });

  it('follows a job known after a lost answer when sending stays impossible', async () => {
    const s = service({ GET: [unknownId, job('running')], POST: ['lost', [503]] });
    expect(await send(s)).toEqual({ kind: 'pending' });
  });

  it.each<[string, Answer[], Answer[]]>([
    ['the service is gone after it', [unknownId, 'down'], ['lost']],
    ['it never shows the job', [unknownId], [[500]]],
    ['the token is then refused on looking up', [unknownId, [401]], ['lost']],
    ['the token is then refused on sending', [unknownId], ['lost', [401]]],
    ['then only 503', [unknownId, 'down'], [[500], [503]]],
  ])('after an unanswered send never says nothing was sent: %s', async (_, GET, POST) => {
    const result = await send(service({ GET, POST }));
    expect(result.kind).toBe('reject');
    expect((result as any).message).toContain(MAY_BE_LIVE);
    expect((result as any).message).not.toContain('Nothing was sent');
  });

  it('does not say nothing was sent while an earlier run is still publishing', async () => {
    const result = await send(service({ GET: [job('running')], POST: [[503]] }));
    expect(result).toEqual({ kind: 'reject', message: EARLIER_BEING_PUBLISHED });
  });

  // an edit, a delete and a Postiz restart all cancel the run
  it('stops without sending when the run is cancelled', async () => {
    const s = service({ GET: ['down', 'down', unknownId], POST: [[202]] });
    const result = await sendJob(body, 'combo', {
      ...s.deps,
      cancelled: () => s.elapsed() > 0,
    });
    expect(result).toEqual({ kind: 'reject', message: STOPPED });
    expect(STOPPED).toContain('before anything was sent');
    expect(s.posts()).toHaveLength(0);
    expect(s.elapsed()).toBeLessThan(60_000);
  });

  it('says it may be live when cancelled after an unanswered send', async () => {
    const s = service({ GET: [unknownId], POST: ['lost'] });
    const result = await sendJob(body, 'combo', {
      ...s.deps,
      cancelled: () => s.elapsed() > 0,
    });
    expect(result).toEqual({ kind: 'reject', message: MAY_BE_LIVE });
  });

  it('refuses when the token is refused or the service is not set up', async () => {
    const refused = await send(service({ GET: [[401]] }));
    expect((refused as any).message).toContain('Nothing was sent');
    expect((await sendJob(body, 'combo', { ...service({}).deps, env: {} })).kind).toBe('reject');
  });

  it('refuses an id the service would not take', async () => {
    const s = service({});
    expect((await sendJob({ ...body, id: '../session' }, 'combo', s.deps)).kind).toBe('reject');
    expect(s.calls).toHaveLength(0);
  });
});

describe('TikTok (browser) job status', () => {
  const status = (answer: Answer) => jobStatus('p1', '@combo', service({ GET: [answer] }).deps);

  it.each(['queued', 'running'])('is pending while %s', async (state) => {
    expect(await status(job(state))).toEqual({ kind: 'pending' });
  });

  it('completes with the video id and link', async () => {
    expect(await status(job('published', { link }))).toEqual({
      kind: 'completed',
      postId: '7300000000000000001',
      releaseURL: link,
    });
  });

  it('completes without a link with the profile', async () => {
    expect(await status(job('published'))).toEqual({
      kind: 'completed',
      postId: 'missing',
      releaseURL: 'https://www.tiktok.com/@combo',
    });
  });

  it('fails with the reason, without the token', async () => {
    const result = await status(job('failed', { reason: 'too long secret-token' }));
    expect(result.kind).toBe('reject');
    expect((result as any).message).toContain('too long');
    expect(JSON.stringify(result)).not.toContain('secret-token');
  });

  it('warns that an unknown job may be live', async () => {
    expect((await status(job('unknown'))) as any).toMatchObject({
      kind: 'reject',
      message: MAY_BE_LIVE,
    });
  });

  it('gives the login address when TikTok wants a login', async () => {
    expect((await status(job('needs_login'))) as any).toMatchObject({
      kind: 'reject',
      message: `TikTok wants a login again. Log in at ${LOGIN}`,
    });
  });

  it('fails on an id the service does not know', async () => {
    const result = await status(unknownId);
    expect(result.kind).toBe('reject');
    expect((result as any).message).toContain('no record');
  });

  it.each<[string, Answer]>([
    ['no answer', 'down'],
    ['a server error', [500]],
    ['a 503', [503]],
    ['a refused token', [401]],
    ['a state it does not know', job('paused')],
  ])('asks again on %s', async (_, answer) => {
    expect((await status(answer)).kind).toBe('retry');
  });
});
