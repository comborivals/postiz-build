// The TikTok (browser) channel's side of our private publishing service
// (Combo Rival, comborivals/postiz-build): the calls, and what each answer
// means for Postiz. No Postiz imports, so it is tested on its own.
//
// Calls go only to TIKTOK_POSTER_URL. It is a private address, so the plain
// fetch is used, not Postiz's this.fetch, which refuses private addresses.
// The token never goes into a result, an error or a log.

export const MAY_BE_LIVE =
  'It may be live on TikTok. Check TikTok before posting again.';
export const EARLIER_BEING_PUBLISHED =
  'An earlier version of this post is being published on TikTok right now and cannot be stopped. Check TikTok before you post again.';
export const EARLIER_MAY_BE_LIVE =
  'An earlier version of this post may be live on TikTok. Check TikTok before you post again.';
export const NOTHING_SENT =
  'The TikTok service did not answer for 5 minutes. Nothing was sent. Schedule the post again.';
export const NOT_TAKEN =
  'The TikTok service could not take the post for 5 minutes. Nothing was sent. Schedule the post again.';
// an edit, a delete and a Postiz restart cancel a run alike
export const STOPPED =
  'This run was stopped before anything was sent. Schedule the post again if it is still wanted.';
export const CAPTION_MAX = 4000;
// What Postiz stores as the channel's token: the real one stays in the env
export const STORED_TOKEN = 'tiktok-browser';
// The stored "lifetime", which makes Postiz check the login once a day
export const LOGIN_CHECK_SECONDS = 24 * 60 * 60;

const CALL_TIMEOUT = 15_000;
// Postiz's nginx gives up on the connect request after 60 s
export const CONNECT_TIMEOUT = 55_000;
export const CHECK_TIMEOUT = 75_000;
// how long one publish run waits for a service that does not answer (a restart
// takes a minute or two), well inside the activity's 30 minutes
export const SEND_WINDOW = 5 * 60_000;
const SEND_WAIT = 15_000;
const JOB_ID = /^[A-Za-z0-9_-]{1,128}$/;
// network errors that mean the request never arrived
const NOT_REACHED = [
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
];

const NOT_SET_UP =
  'TikTok service not set up: TIKTOK_POSTER_URL, TIKTOK_POSTER_TOKEN.';
const BAD_STATES = ['logged_out', 'challenge', 'wrong_account', 'page_changed'];

export type TiktokBrowserSettings = {
  allow_comments?: boolean;
  ai_label?: boolean;
  your_brand?: boolean;
};

export type JobBody = {
  id: string;
  videoUrl: string;
  caption: string;
  settings: {
    visibility: 'everyone';
    allowComments: boolean;
    aiLabel: boolean;
    yourBrand: boolean;
  };
};

export type PosterDeps = {
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  wait?: (ms: number) => Promise<unknown>;
  log?: (line: string) => void;
  now?: () => number;
  // true once nothing waits for this run any more (post edited or deleted)
  cancelled?: () => boolean;
};

// reject: final, the post failed with this message
// retry: an ordinary error, Postiz asks again (status checks only)
export type Failure = { kind: 'reject' | 'retry'; message: string };
// live: the post failed, but TikTok has a video of it, whose link is kept
export type Live = {
  kind: 'live';
  message: string;
  postId: string;
  releaseURL: string;
};
export type SendResult = { kind: 'pending' } | Live | Failure;
export type StatusResult =
  | { kind: 'pending' }
  | { kind: 'completed'; postId: string; releaseURL: string }
  | Failure;

export function posterConfig(env: Record<string, string | undefined>) {
  const url = env.TIKTOK_POSTER_URL?.trim().replace(/\/+$/, '');
  const token = env.TIKTOK_POSTER_TOKEN?.trim();
  return url && token ? { url, token } : undefined;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntity(match: string, name: string) {
  if (name[0] !== '#') {
    return ENTITIES[name.toLowerCase()] ?? match;
  }
  const code =
    name[1] === 'x' || name[1] === 'X'
      ? parseInt(name.slice(2), 16)
      : Number(name.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : match;
}

// "words (address)", or the words alone when they already show the address
function linkText(_match: string, href: string, words: string) {
  if (!/^(https?|mailto):/i.test(href)) {
    return words;
  }
  const address = href.replace(/^mailto:/i, '');
  const bare = (text: string) =>
    text.replace(/<[^<>]*>/g, '').replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
  if (!words.trim()) {
    return address;
  }
  return bare(words).includes(bare(address)) ? words : `${words} (${address})`;
}

// The stored content of a post as the caption. Upstream's sanitiser is not used
// (patch 0006): it leaves "&" escaped in text without <p>. Stored content is
// HTML: the dashboard and the public API escape text holding a "<" on save,
// even when no tag is left in it. So entities are decoded once, tags or not.
export function plainCaption(content: string) {
  let text = content || '';
  if (/<\/?(p|br|div|span|strong|b|em|i|u|a|ul|ol|li|h[1-6])(\s[^<>]*)?\/?>/i.test(text)) {
    text = text
      .replace(/<li(\s[^<>]*)?>\s*(<p(\s[^<>]*)?>)?/gi, '- ')
      .replace(/<\/p>\s*<\/li>/gi, '</li>')
      .replace(/<\/(p|div|li|h[1-6])>\s*/gi, '\n')
      .replace(/<br(\s[^<>]*)?\/?>/gi, '\n')
      .replace(/<a\s[^<>]*?href="([^"<>]*)"[^<>]*>([\s\S]*?)<\/a>/gi, linkText)
      .replace(/<\/?[a-z][^<>]*>/gi, '');
  }
  return text
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/gi, decodeEntity)
    .replace(/\u00a0/g, ' ')
    .trim();
}

export function videoProblem(media?: Array<{ path: string }>) {
  if (media?.length !== 1 || !/\.mp4(\?.*)?$/i.test(media[0].path || '')) {
    return 'TikTok (browser) takes exactly one MP4 video';
  }
  return undefined;
}

const isOn = (value: unknown, fallback: boolean) =>
  value === undefined || value === null || value === ''
    ? fallback
    : value === true || value === 'true';

export function jobBody(
  id: string,
  videoUrl: string,
  caption: string,
  settings: TiktokBrowserSettings
): JobBody {
  return {
    id,
    videoUrl,
    caption,
    settings: {
      visibility: 'everyone',
      allowComments: isOn(settings?.allow_comments, true),
      aiLabel: isOn(settings?.ai_label, false),
      yourBrand: isOn(settings?.your_brand, false),
    },
  };
}

// One call to the service. status 0 is no answer at all (network or time
// limit); unreached says the request never arrived
async function call(
  deps: PosterDeps,
  config: { url: string; token: string },
  path: string,
  options: { body?: unknown; timeout?: number } = {}
): Promise<{ status: number; data: any; unreached?: boolean }> {
  try {
    const response = await (deps.fetch || fetch)(`${config.url}${path}`, {
      method: options.body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${config.token}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      // the token must not follow a redirect anywhere else
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeout || CALL_TIMEOUT),
    });
    let data: any = {};
    try {
      data = (await response.json()) || {};
    } catch {
      data = {};
    }
    return { status: response.status, data };
  } catch (err: any) {
    // undici wraps the network error, with one entry per address tried
    const errors: any[] = err?.cause?.errors || [err?.cause];
    return {
      status: 0,
      data: {},
      unreached: errors.every((e) => NOT_REACHED.includes(e?.code)),
    };
  }
}

// Text from the service, safe to show: never the token
const shown = (value: unknown, token: string) =>
  typeof value === 'string' ? value.split(token).join('[hidden]') : '';

const answered = (status: number) =>
  status ? `answered ${status}` : 'did not answer';

const noAnswer = (status: number) => status === 0 || status >= 500;

const reject = (message: string): Failure => ({ kind: 'reject', message });
const retry = (message: string): Failure => ({ kind: 'retry', message });

// The login page's address is not in this public code: TIKTOK_LOGIN_URL
function loginHint(env: Record<string, string | undefined>) {
  const url = env.TIKTOK_LOGIN_URL?.trim();
  return url
    ? `Log in at ${url}`
    : "Log in to TikTok again on the poster's login page";
}

const stateName = (state: string) => state.replace(/_/g, ' ');

// Upstream shows a connect error for 3 seconds only: keep these short, with
// the most important words first
export async function connectAccount(
  deps: PosterDeps = {}
): Promise<{ account: string } | { error: string }> {
  const env = deps.env || process.env;
  const config = posterConfig(env);
  if (!config) {
    return { error: NOT_SET_UP };
  }
  const { status, data } = await call(deps, config, '/v1/session', {
    timeout: CONNECT_TIMEOUT,
  });
  if (status === 200 && data.state === 'ok' && typeof data.account === 'string' && data.account) {
    return { account: data.account };
  }
  if (status === 200 && BAD_STATES.includes(data.state)) {
    return {
      error: `${loginHint(env)}, then connect again (${stateName(data.state)}).`,
    };
  }
  if (status === 409) {
    return { error: 'TikTok browser busy. Try again in a minute.' };
  }
  return {
    error: status
      ? `TikTok service error (${status}). Try again.`
      : 'TikTok service did not answer. Try again.',
  };
}

// The daily check. Returns a problem only when the service says the login is
// bad: busy, no answer or an odd answer must not raise a false alarm.
export async function checkLogin(deps: PosterDeps = {}): Promise<string | undefined> {
  const log = deps.log || ((line: string) => console.warn(line));
  const env = deps.env || process.env;
  const config = posterConfig(env);
  if (!config) {
    log(`[tiktok-browser] login not checked: ${NOT_SET_UP}`);
    return undefined;
  }
  const { status, data } = await call(deps, config, '/v1/session', {
    timeout: CHECK_TIMEOUT,
  });
  if (status === 200 && BAD_STATES.includes(data.state)) {
    const reason = shown(data.reason, config.token);
    return `${loginHint(env)} (TikTok ${stateName(data.state)}${
      reason ? `: ${reason}` : ''
    })`;
  }
  if (status !== 409 && !(status === 200 && data.state === 'ok')) {
    log(`[tiktok-browser] login not checked: the service ${answered(status)}`);
  }
  return undefined;
}

export function profileUrl(account: string) {
  return `https://www.tiktok.com/@${(account || '').replace(/^@/, '')}`;
}

// A published job as Postiz stores it. 'missing' is Postiz's own word for a
// post whose id is not known.
function published(data: any, account: string, token: string) {
  const link = shown(data.link, token);
  return {
    postId: /\/video\/(\d+)/.exec(link)?.[1] || 'missing',
    releaseURL: link || profileUrl(account),
  };
}

const inProgress = (state: unknown) => state === 'queued' || state === 'running';

// Sends a post. The id is the Postiz post id, and the service never publishes
// an id twice, so sending is safe to repeat. The other side of that: a
// repeating or re-scheduled post keeps its id, and the service would answer it
// with the first publication. So the id is looked up first, and one that was
// already published fails instead of reading as a new success.
//
// It never ends in an ordinary error: Postiz would run it five more times at
// once and then say the post was sent. It waits out a restart of the service
// itself, and says what is known when the time is up.
export async function sendJob(
  body: JobBody,
  account: string,
  deps: PosterDeps = {}
): Promise<SendResult> {
  const config = posterConfig(deps.env || process.env);
  if (!config) {
    return reject(NOT_SET_UP);
  }
  if (!JOB_ID.test(body.id)) {
    return reject('This post has an id the TikTok service does not take. Duplicate it in Postiz.');
  }
  const wait = deps.wait || ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  const now = deps.now || Date.now;
  const cancelled = deps.cancelled || (() => false);
  const end = now() + SEND_WINDOW;
  const path = `/v1/posts/${body.id}`;

  // a request to post went out and its answer is lost: the service may have it
  let unsure = false;
  // the job as last looked up
  let job: any = {};
  // every try so far was answered 503
  let only503 = true;

  // never claim "nothing was sent" after an unanswered request
  const refused = (what: string) =>
    reject(`${what} ${unsure ? MAY_BE_LIVE : 'Nothing was sent.'}`);

  const stopped = () => reject(unsure ? MAY_BE_LIVE : STOPPED);

  const earlierLive = (data: any): Live => {
    const found = published(data, account, config.token);
    return {
      kind: 'live',
      ...found,
      message: `An earlier version of this post is already live on TikTok: ${found.releaseURL}. To publish the new version too, duplicate the post in Postiz.`,
    };
  };

  // 409: the id has other content and cannot take this one
  const conflict = async (): Promise<SendResult> => {
    if (!inProgress(job.state) && job.state !== 'published' && job.state !== 'unknown') {
      const again = await call(deps, config, path);
      job = again.status === 200 ? again.data : {};
    }
    if (inProgress(job.state)) {
      return reject(EARLIER_BEING_PUBLISHED);
    }
    return job.state === 'published' ? earlierLive(job) : reject(EARLIER_MAY_BE_LIVE);
  };

  for (;;) {
    if (cancelled()) {
      return stopped();
    }

    const known = await call(deps, config, path);
    if (noAnswer(known.status)) {
      only503 = only503 && known.status === 503;
    } else {
      if (known.status !== 200 && known.status !== 404) {
        return refused(`The TikTok service refused the request (${known.status}).`);
      }
      job = known.status === 200 ? known.data : {};
      // after a lost answer, sending again is what tells whether the job is ours
      if (!unsure && job.state === 'published') {
        const found = published(job, account, config.token);
        return {
          kind: 'live',
          ...found,
          message: `This post was already published on TikTok: ${found.releaseURL}. Nothing new was posted. A repeating or re-scheduled post cannot be published twice: duplicate the post in Postiz to post it again.`,
        };
      }
      if (!unsure && job.state === 'unknown') {
        return reject(`This post was sent to TikTok before. ${MAY_BE_LIVE}`);
      }

      if (cancelled()) {
        return stopped();
      }
      const { status, data, unreached } = await call(deps, config, '/v1/posts', { body });
      if (status === 200 || status === 202) {
        return { kind: 'pending' };
      }
      if (status === 409) {
        return conflict();
      }
      if (!noAnswer(status)) {
        return refused(
          `The TikTok service refused the post: ${shown(data.error, config.token) || status}.`
        );
      }
      only503 = only503 && status === 503;
      // 503 is the service saying it did not take the job
      if (status !== 503 && !unreached) {
        unsure = true;
      }
    }

    if (now() + SEND_WAIT >= end) {
      break;
    }
    await wait(SEND_WAIT);
  }

  if (!unsure) {
    // a job from an earlier run, whose content could not be compared
    if (inProgress(job.state)) {
      return reject(EARLIER_BEING_PUBLISHED);
    }
    return reject(only503 ? NOT_TAKEN : NOTHING_SENT);
  }
  // the service has the job: the status checks say how it ends
  if (inProgress(job.state) || job.state === 'published' || job.state === 'unknown') {
    return { kind: 'pending' };
  }
  return reject(`The TikTok service did not answer for 5 minutes. ${MAY_BE_LIVE}`);
}

export async function jobStatus(
  id: string,
  account: string,
  deps: PosterDeps = {}
): Promise<StatusResult> {
  const env = deps.env || process.env;
  const config = posterConfig(env);
  if (!config) {
    return retry(NOT_SET_UP);
  }
  const { status, data } = await call(deps, config, `/v1/posts/${encodeURIComponent(id)}`);
  if (status === 404) {
    return reject('The TikTok service has no record of this post. Check TikTok before posting again.');
  }
  if (status !== 200) {
    return retry(`The TikTok service ${answered(status)}`);
  }
  switch (data.state) {
    case 'queued':
    case 'running':
      return { kind: 'pending' };
    case 'published':
      return { kind: 'completed', ...published(data, account, config.token) };
    case 'failed':
      return reject(
        `TikTok post failed: ${shown(data.reason, config.token) || 'no reason given'}`
      );
    case 'unknown':
      return reject(MAY_BE_LIVE);
    case 'needs_login':
      return reject(`TikTok wants a login again. ${loginHint(env)}`);
    default:
      return retry('The TikTok service gave a state this channel does not know');
  }
}
