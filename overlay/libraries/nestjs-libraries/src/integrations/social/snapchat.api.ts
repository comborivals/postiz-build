// Snapchat Public Profile API helpers (Combo Rival, comborivals/postiz-build).
//
// Pure functions with no Nest / Postiz imports, so the jest config of this repo
// can test them on their own. The provider (snapchat.provider.ts) does the
// network calls and uses these to build every request and read every answer.
//
// Source: Snap's docs, read 2026-12-16:
//   https://developers.snap.com/api/marketing-api/Public-Profile-API/GetStarted
//   https://developers.snap.com/api/marketing-api/Public-Profile-API/Profiles
//   https://developers.snap.com/api/marketing-api/Public-Profile-API/ProfileAssetManagement
//   https://developers.snap.com/api/marketing-api/Public-Profile-API/Metrics
//   https://developers.snap.com/marketing-api/Ads-API/authentication
import { createCipheriv, randomBytes } from 'crypto';

export const SNAP_AUTHORIZE_URL =
  'https://accounts.snapchat.com/login/oauth2/authorize';
export const SNAP_TOKEN_URL =
  'https://accounts.snapchat.com/login/oauth2/access_token';
export const SNAP_API = 'https://businessapi.snapchat.com';

// snapchat-profile-api is the Public Profile scope. The docs don't say which
// scope the write endpoints need, so the marketing scope (read and write on the
// Marketing APIs) is asked for too.
export const SNAP_SCOPES = ['snapchat-profile-api', 'snapchat-marketing-api'];

// "If your file is larger than 32 MB, split" (ProfileAssetManagement → Media)
export const SNAP_PART_SIZE = 32 * 1024 * 1024;
export const SNAP_MAX_PARTS = 35;
export const SNAP_MAX_MEDIA_BYTES = 1024 * 1024 * 1024;

export const SNAP_MAX_IMAGE_WIDTH = 4320;
export const SNAP_MAX_IMAGE_HEIGHT = 7680;

export const SNAP_CAPTION_MAX = 250;
export const SNAP_SPOTLIGHT_DESCRIPTION_MAX = 160;
export const SNAP_SAVED_STORY_TITLE_MAX = 45;
export const SNAP_LINK_STICKER_TEXT_MAX = 40;

export type SnapPostType = 'story' | 'spotlight' | 'saved_story';
export type SnapStoryTtl = 'ONE_DAY' | 'TWO_DAYS' | 'THREE_DAYS' | 'ONE_WEEK';

export const SNAP_TTLS: SnapStoryTtl[] = [
  'ONE_DAY',
  'TWO_DAYS',
  'THREE_DAYS',
  'ONE_WEEK',
];

export interface SnapchatSettings {
  post_type?: SnapPostType;
  // Story
  story_ttl?: SnapStoryTtl;
  // Story and Spotlight: the text of the post goes on the Snap as one caption
  // (Story) or as the description (Spotlight)
  caption_position?: number; // 0-1 from the top, Snap's default is 2/3 down
  link?: string;
  link_sticker_text?: string;
  link_sticker_x?: number;
  link_sticker_y?: number;
  // Spotlight
  locale?: string;
  shown_on_profile?: boolean;
  // Saved Story
  saved_story_title?: string;
}

export interface SnapProfile {
  id: string;
  name: string;
  username: string;
  picture: string;
  organizationId?: string;
}

// ---------------------------------------------------------------------------
// OAuth

export function authorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  scopes?: string[];
}) {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    scope: (params.scopes || SNAP_SCOPES).join(' '),
    state: params.state,
  });
  return `${SNAP_AUTHORIZE_URL}?${query.toString()}`;
}

export function tokenRequestBody(
  params:
    | { grant: 'code'; code: string; redirectUri: string }
    | { grant: 'refresh'; refreshToken: string; redirectUri: string },
  client: { id: string; secret: string }
) {
  const body = new URLSearchParams({
    client_id: client.id,
    client_secret: client.secret,
    // "redirect_uri is required on every /access_token call"
    redirect_uri: params.redirectUri,
  });
  if (params.grant === 'code') {
    body.set('grant_type', 'authorization_code');
    body.set('code', params.code);
  } else {
    body.set('grant_type', 'refresh_token');
    body.set('refresh_token', params.refreshToken);
  }
  return body;
}

export function parseToken(json: any) {
  if (!json?.access_token) {
    throw new Error(
      `Snapchat did not return an access token: ${
        json?.error_description || json?.error || 'no details'
      }`
    );
  }
  return {
    accessToken: String(json.access_token),
    refreshToken: json.refresh_token ? String(json.refresh_token) : undefined,
    expiresIn: Number(json.expires_in) || 3600,
    scopes: typeof json.scope === 'string' ? json.scope.split(' ') : undefined,
  };
}

// GET /v1/public_profiles/my_profile
export function parseMyProfile(json: any): SnapProfile {
  const profile = json?.public_profile;
  if (!profile?.id) {
    throw new Error(
      'This Snapchat account has no Public Profile. Create one in the Snapchat app first.'
    );
  }
  const logos = profile.logo_urls || {};
  return {
    id: String(profile.id),
    name: String(profile.display_name || profile.snap_user_name || 'Snapchat'),
    username: String(profile.snap_user_name || profile.id),
    picture: String(
      logos.original_logo_url ||
        logos.manage_profile_logo_url ||
        logos.mega_profile_logo_url ||
        ''
    ),
    organizationId: profile.organization_id
      ? String(profile.organization_id)
      : undefined,
  };
}

export function profileUrl(username: string) {
  return `https://www.snapchat.com/add/${encodeURIComponent(username)}`;
}

// ---------------------------------------------------------------------------
// Media: AES-256-CBC, no salt, PKCS#7 padding (openssl enc's default), with a
// random 32-byte key and 16-byte iv sent base64-encoded when the media is made.

export function encryptMedia(
  data: Buffer,
  key: Buffer = randomBytes(32),
  iv: Buffer = randomBytes(16)
) {
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  return {
    encrypted,
    key: key.toString('base64'),
    iv: iv.toString('base64'),
  };
}

export function splitParts(data: Buffer, partSize = SNAP_PART_SIZE): Buffer[] {
  if (data.length === 0) {
    return [];
  }
  const parts: Buffer[] = [];
  for (let start = 0; start < data.length; start += partSize) {
    parts.push(data.subarray(start, start + partSize));
  }
  return parts;
}

export function mediaKind(path: string): 'VIDEO' | 'IMAGE' {
  const clean = path.split('?')[0].toLowerCase();
  return /\.(mp4|mov|m4v)$/.test(clean) ? 'VIDEO' : 'IMAGE';
}

// POST /v1/public_profiles/{id}/media
export function createMediaBody(params: {
  type: 'VIDEO' | 'IMAGE';
  name: string;
  key: string;
  iv: string;
}) {
  return {
    type: params.type,
    name: params.name.slice(0, 100) || 'postiz-media',
    key: params.key,
    iv: params.iv,
  };
}

export function parseCreateMedia(json: any) {
  if (!json?.media_id || !json?.add_path || !json?.finalize_path) {
    throw new Error('Snapchat did not return a media id and upload paths');
  }
  return {
    mediaId: String(json.media_id),
    addPath: String(json.add_path),
    finalizePath: String(json.finalize_path),
  };
}

// add_path / finalize_path come back as paths ("/us/v1/..."). Only a path on
// Snap's own API host is ever called, so an answer can't send the upload
// somewhere else.
export function apiUrl(path: string) {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error(`Unexpected Snapchat upload path: ${path}`);
  }
  return `${SNAP_API}${path}`;
}

// ---------------------------------------------------------------------------
// Text

export function plainText(html: string) {
  return (html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export function maxLengthFor(settings?: SnapchatSettings) {
  switch (settings?.post_type) {
    case 'spotlight':
      return SNAP_SPOTLIGHT_DESCRIPTION_MAX;
    default:
      return SNAP_CAPTION_MAX;
  }
}

// ---------------------------------------------------------------------------
// Post bodies

function overlayFields(settings: SnapchatSettings, caption: string) {
  const body: Record<string, any> = {};
  if (settings.link) {
    body.link = settings.link;
    if (settings.link_sticker_text) {
      body.link_sticker_text = settings.link_sticker_text;
    }
    if (
      typeof settings.link_sticker_x === 'number' &&
      typeof settings.link_sticker_y === 'number'
    ) {
      body.link_sticker_placement = {
        center_x: settings.link_sticker_x,
        center_y: settings.link_sticker_y,
      };
    }
  }
  if (caption) {
    const item: Record<string, any> = { text: caption };
    if (typeof settings.caption_position === 'number') {
      item.center_y = settings.caption_position;
    }
    body.captions = [item];
  }
  return body;
}

// POST /v1/public_profiles/{id}/stories. The text of the post, when there is
// one, is shown on the Snap as its caption.
export function storyBody(
  mediaId: string,
  settings: SnapchatSettings,
  caption: string
) {
  const body: Record<string, any> = { media_id: mediaId };
  if (settings.story_ttl && settings.story_ttl !== 'ONE_DAY') {
    body.customized_ttl = { ttl: settings.story_ttl };
  }
  return { ...body, ...overlayFields(settings, caption) };
}

// POST /v1/public_profiles/{id}/spotlights. The text of the post is the
// description, hashtags included.
export function spotlightBody(
  mediaId: string,
  settings: SnapchatSettings,
  description: string
) {
  const body: Record<string, any> = {
    media_id: mediaId,
    locale: settings.locale || 'en_US',
  };
  if (description) {
    body.description = description;
  }
  return { ...body, ...overlayFields(settings, '') };
}

// POST /v1/public_profiles/{id}/saved_stories: one saved story, its Snaps in
// the order of the media.
export function savedStoryBody(title: string, mediaIds: string[]) {
  return {
    saved_stories: [
      {
        title,
        snap_sources: mediaIds.map((media_id) => ({ media_id })),
      },
    ],
  };
}

export function savedStoryTitle(settings: SnapchatSettings, text: string) {
  const title = (settings.saved_story_title || text || '').trim();
  return Array.from(title)
    .slice(0, SNAP_SAVED_STORY_TITLE_MAX)
    .join('')
    .trim();
}

export function parseSavedStoryId(json: any): string | undefined {
  const id = json?.saved_stories?.[0]?.saved_story?.id;
  return id ? String(id) : undefined;
}

// ---------------------------------------------------------------------------
// Checks made before anything is uploaded, so a post Snap would refuse fails
// with a clear message instead of after the upload.

export function settingsProblem(
  settings: SnapchatSettings,
  text: string,
  media: { path: string }[]
): string | undefined {
  const type = settings.post_type || 'story';
  if (!['story', 'spotlight', 'saved_story'].includes(type)) {
    return 'Pick Story, Spotlight or Saved Story for Snapchat';
  }
  if (!media.length) {
    return 'Snapchat needs a photo or a video in the post';
  }
  if (type === 'spotlight') {
    if (media.length !== 1 || mediaKind(media[0].path) !== 'VIDEO') {
      return 'A Snapchat Spotlight takes exactly one video (.mp4)';
    }
    if (Array.from(text).length > SNAP_SPOTLIGHT_DESCRIPTION_MAX) {
      return `A Spotlight description is at most ${SNAP_SPOTLIGHT_DESCRIPTION_MAX} characters`;
    }
  }
  if (type === 'story' && Array.from(text).length > SNAP_CAPTION_MAX) {
    return `A Snapchat caption is at most ${SNAP_CAPTION_MAX} characters`;
  }
  if (type === 'saved_story' && !savedStoryTitle(settings, text)) {
    return 'A Snapchat Saved Story needs a title';
  }
  if (settings.story_ttl && !SNAP_TTLS.includes(settings.story_ttl)) {
    return 'The Story length must be 1, 2, 3 or 7 days';
  }
  if (settings.link && !/^https?:\/\/\S+$/i.test(settings.link)) {
    return 'The Snapchat link must be a full http(s) address';
  }
  if (
    settings.link_sticker_text &&
    Array.from(settings.link_sticker_text).length > SNAP_LINK_STICKER_TEXT_MAX
  ) {
    return `The link sticker text is at most ${SNAP_LINK_STICKER_TEXT_MAX} characters`;
  }
  if (settings.link_sticker_text && !settings.link) {
    return 'The link sticker text needs a link';
  }
  for (const value of [
    settings.caption_position,
    settings.link_sticker_x,
    settings.link_sticker_y,
  ]) {
    if (typeof value === 'number' && (value < 0 || value > 1)) {
      return 'Positions on the Snap are between 0 and 1';
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Errors: {request_status: "ERROR", debug_message, display_message, error_code}

export function snapErrorMessage(body: string): string | undefined {
  try {
    const json = JSON.parse(body);
    const message =
      json?.display_message ||
      json?.debug_message ||
      json?.error_description ||
      json?.message;
    const code = json?.error_code;
    if (!message && !code) {
      return undefined;
    }
    return [code, message].filter(Boolean).join(': ');
  } catch {
    return undefined;
  }
}

// One line for the logs about a failed Snap call: the endpoint, the HTTP
// status, Snap's error code and message, its request id headers, the scopes
// asked for and granted, and the body (cut to 2000 characters). Cookie and
// authorization headers are dropped, and any token or secret in the body is
// replaced, so the line never carries a credential.
const SECRET_HEADER = /cookie|authorization|token|secret|api[-_]?key/i;
const SECRET_FIELD =
  /("?(?:access_token|refresh_token|id_token|client_secret|code_verifier|token)"?\s*[:=]\s*"?)[^"&,\s}]+/gi;

export function redactSecrets(text: string): string {
  return text
    .replace(SECRET_FIELD, '$1[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer [redacted]');
}

export function describeSnapFailure(params: {
  method: string;
  url: string;
  status: number;
  statusText?: string;
  headers?: Record<string, string>;
  body: string;
  scopesRequested?: string[];
  scopesGranted?: string[];
  problem?: string;
}): string {
  const headers = Object.entries(params.headers || {})
    .filter(([name]) => !SECRET_HEADER.test(name))
    .map(([name, value]) => `${name}=${redactSecrets(String(value))}`)
    .join('; ');
  const requestIds = Object.entries(params.headers || {})
    .filter(([name]) => /request[-_]?id|trace|correlation/i.test(name))
    .map(([name, value]) => `${name}=${value}`)
    .join(', ');
  const body = redactSecrets(params.body || '');
  const shortBody =
    body.length > 2000
      ? `${body.slice(0, 2000)}… [${body.length - 2000} more chars]`
      : body;
  let requestId = '';
  try {
    requestId = JSON.parse(params.body)?.request_id || '';
  } catch {
    requestId = '';
  }
  return [
    `Snapchat ${params.method} ${params.url.split('?')[0]}`,
    `HTTP ${params.status}${params.statusText ? ' ' + params.statusText : ''}`,
    params.problem ? `problem: ${params.problem}` : '',
    `snap error: ${snapErrorMessage(params.body) || 'none in body'}`,
    `request id: ${[requestId, requestIds].filter(Boolean).join(', ') || 'none'}`,
    `scopes requested: ${(params.scopesRequested || []).join(' ') || 'unknown'}`,
    `scopes granted: ${(params.scopesGranted || []).join(' ') || 'not reported by Snap'}`,
    `headers: ${headers || 'none'}`,
    `body: ${shortBody ? shortBody : '(empty)'}`,
  ]
    .filter(Boolean)
    .join(' | ');
}

export type SnapErrorKind = 'refresh-token' | 'bad-body' | 'retry';

// How Postiz should treat a failed Snap call (SocialAbstract.handleErrors).
// Every answer names the HTTP status, so a failure Snap sends with an empty
// body still says in the logs what Snap answered, instead of "Unknown Error".
export function snapErrorFor(
  body: string,
  status: number
): { type: SnapErrorKind; value: string } | undefined {
  const message = snapErrorMessage(body);
  if (status === 401 || body.includes('invalid_token')) {
    return {
      type: 'refresh-token',
      value: message || `Snapchat token expired (HTTP ${status})`,
    };
  }
  if (body.includes('AUTHORIZATION_PERMISSION_DENIED')) {
    return {
      type: 'bad-body',
      value: `Snapchat refused the request (HTTP ${status}): the app is not approved by Snap yet, or this account cannot post to the profile`,
    };
  }
  if (body.includes('MEDIA_EXPIRED')) {
    return { type: 'retry', value: 'Snapchat media expired, retrying' };
  }
  if (message) {
    return { type: 'bad-body', value: `Snapchat (HTTP ${status}): ${message}` };
  }
  if (status === 429 || status >= 500) {
    return {
      type: 'retry',
      value: `Snapchat answered HTTP ${status} with no details`,
    };
  }
  if (status === 403) {
    return {
      type: 'bad-body',
      value:
        'Snapchat refused the request (HTTP 403, no details): the client ID is probably not allowlisted for the Public Profile API yet, or this account cannot manage the profile',
    };
  }
  return {
    type: 'bad-body',
    value: `Snapchat answered HTTP ${status} with no details`,
  };
}

// ---------------------------------------------------------------------------
// Stats: GET /v1/public_profiles/{id}/stats?assetType=PROFILE&granularity=DAY
// → assets[].timeseries[].{start_time, fields[].{field.field_name, stats[].value}}

export function statsQuery(params: {
  assetType: string;
  fields: string[];
  start: Date;
  end: Date;
}) {
  const day = (d: Date) => `${d.toISOString().slice(0, 10)}T00:00:00Z`;
  return new URLSearchParams({
    assetType: params.assetType,
    fields: params.fields.join(','),
    granularity: 'DAY',
    startTime: day(params.start),
    endTime: day(params.end),
  }).toString();
}

export function parseDailyStats(
  json: any
): Record<string, { date: string; total: string }[]> {
  const out: Record<string, { date: string; total: string }[]> = {};
  for (const asset of json?.assets || []) {
    for (const point of asset?.timeseries || []) {
      const date = String(point?.start_time || '').slice(0, 10);
      if (!date) {
        continue;
      }
      for (const field of point?.fields || []) {
        const name = field?.field?.field_name;
        if (!name) {
          continue;
        }
        const total = (field?.stats || []).reduce(
          (sum: number, s: any) => sum + (Number(s?.value) || 0),
          0
        );
        (out[name] ||= []).push({ date, total: String(total) });
      }
    }
  }
  return out;
}
