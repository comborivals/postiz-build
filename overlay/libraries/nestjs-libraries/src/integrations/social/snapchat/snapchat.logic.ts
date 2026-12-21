// Snapchat (Public Profile API) logic that needs no network or Nest: media
// rules, upload encryption and chunking, the publish steps and their request
// bodies. The provider (../snapchat.provider.ts) does the HTTP calls around it.
// Kept free of @gitroom imports so its spec runs with plain ts-jest.
//
// API reference: https://developers.snap.com/api/marketing-api/Public-Profile-API
// (Profiles, ProfileAssetManagement, Metrics).

import { createCipheriv, randomBytes } from 'crypto';

export const SNAP_BUSINESS_API = 'https://businessapi.snapchat.com';
export const SNAP_ADS_API = 'https://adsapi.snapchat.com';
export const SNAP_ACCOUNTS = 'https://accounts.snapchat.com';

export type SnapchatPostType = 'story' | 'spotlight' | 'saved_story';

// Spotlight description: "can be up to a 160 characters and can include
// hashtags". Stories and Saved Stories take no caption through the API.
export const SPOTLIGHT_DESCRIPTION_MAX = 160;
// Saved Story title: "Limited to 45 characters"
export const SAVED_STORY_TITLE_MAX = 45;
// A Story is one API call per snap; keep a post to a sane number of snaps.
export const STORY_MAX_SNAPS = 20;
// Saved Story: snaps in the given order, combined duration up to 5 minutes
// (checked by Snap, not here: durations are not known without ffmpeg).
export const SAVED_STORY_MAX_SNAPS = 20;

// Multipart upload: part_number 1 to 35, parts up to 32 MB, files up to 1 GB.
// 30 MiB of plaintext per part keeps every encrypted part (plus at most one
// 16-byte padding block on the last one) under 32 MB, and 35 parts cover 1 GB.
export const UPLOAD_PART_SIZE = 30 * 1024 * 1024;
export const UPLOAD_MAX_PARTS = 35;
export const UPLOAD_MAX_BYTES = 1024 * 1024 * 1024;

export const isVideoPath = (path?: string | null) =>
  !!path && /\.(mp4)(\?|#|$)/i.test(path.trim());

export const isSupportedImagePath = (path?: string | null) =>
  !!path && /\.(jpe?g|png)(\?|#|$)/i.test(path.trim());

export const postTypeOf = (settings: any): SnapchatPostType => {
  const type = settings?.type;
  return type === 'spotlight' || type === 'saved_story' ? type : 'story';
};

// The media rules of each post type, from the "Constraints" of the Story and
// Spotlight posting docs. Durations and resolutions (Story 5-60s, Spotlight
// 6-60s, at least 540x960) are checked by Snap when the post is created.
export const checkSnapchatMedia = (
  media: Array<{ path: string }>,
  settings: any
): string | true => {
  const type = postTypeOf(settings);
  const items = (media || []).filter((m) => m?.path);

  if (!items.length) {
    return 'Snapchat requires at least one photo or video';
  }

  const unsupported = items.find(
    (m) => !isVideoPath(m.path) && !isSupportedImagePath(m.path)
  );
  if (unsupported) {
    return 'Snapchat accepts .mp4 videos and .jpg / .png photos only';
  }

  if (type === 'spotlight') {
    if (items.length !== 1 || !isVideoPath(items[0].path)) {
      return 'A Snapchat Spotlight needs exactly one .mp4 video (6-60 seconds, at least 540x960)';
    }
    return true;
  }

  if (type === 'saved_story') {
    if (items.length > SAVED_STORY_MAX_SNAPS) {
      return `A Snapchat Saved Story can have up to ${SAVED_STORY_MAX_SNAPS} snaps here (5 minutes in all)`;
    }
    if (!String(settings?.title || '').trim()) {
      return 'A Snapchat Saved Story needs a title';
    }
    if (String(settings.title).trim().length > SAVED_STORY_TITLE_MAX) {
      return `The Saved Story title can be up to ${SAVED_STORY_TITLE_MAX} characters`;
    }
    return true;
  }

  if (items.length > STORY_MAX_SNAPS) {
    return `A Snapchat Story post can have up to ${STORY_MAX_SNAPS} snaps`;
  }
  return true;
};

// ---------------------------------------------------------------- encryption

export type SnapchatEncryption = { key: Buffer; iv: Buffer };

export const newEncryption = (): SnapchatEncryption => ({
  key: randomBytes(32),
  iv: randomBytes(16),
});

// The Create Media body wants the raw key and iv, base64 encoded.
export const encryptionFields = (enc: SnapchatEncryption) => ({
  key: enc.key.toString('base64'),
  iv: enc.iv.toString('base64'),
});

// Plaintext byte ranges [start, end] (inclusive, as HTTP Range wants them).
export const partRanges = (size: number) => {
  if (!Number.isFinite(size) || size <= 0) {
    throw new Error('The media is empty');
  }
  if (size > UPLOAD_MAX_BYTES) {
    throw new Error('Snapchat accepts media up to 1 GB');
  }
  const ranges: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < size; start += UPLOAD_PART_SIZE) {
    ranges.push({ start, end: Math.min(start + UPLOAD_PART_SIZE, size) - 1 });
  }
  if (ranges.length > UPLOAD_MAX_PARTS) {
    throw new Error('Snapchat accepts media up to 1 GB');
  }
  return ranges;
};

// AES-256-CBC with PKCS#7 padding over the whole file (what `openssl enc
// -aes-256-cbc -nosalt -K -iv` produces), fed one plaintext part at a time so
// the file is never held in memory whole. Every part but the last is a
// multiple of 16 bytes, so each update() returns exactly its own ciphertext
// and the encrypted parts line up with the plaintext parts; the last part also
// carries the padding block from final().
export class SnapchatPartEncryptor {
  private cipher;

  constructor(enc: SnapchatEncryption) {
    this.cipher = createCipheriv('aes-256-cbc', enc.key, enc.iv);
  }

  part(plain: Buffer, last: boolean): Buffer {
    const out = this.cipher.update(plain);
    return last ? Buffer.concat([out, this.cipher.final()]) : out;
  }
}

// ------------------------------------------------------------ publish steps

// Travels through the workflow history between postPending, checkPostStatus
// and finalizePost: small JSON only.
export type SnapchatPendingData = {
  postType: SnapchatPostType;
  profileId: string;
  username: string;
  mediaIds: string[]; // uploaded and finalized, in post order
  description?: string; // Spotlight
  locale?: string; // Spotlight
  skipSaveToProfile?: boolean; // Spotlight
  title?: string; // Saved Story
  // creates that went through (a Story makes one per snap)
  done: number;
  // Arm -> confirm -> publish handshake, as upstream's Pinterest provider:
  // finalizePost arms without mutating, checkPostStatus witnesses, and only a
  // witnessed attempt runs the create. Snap's creates are not idempotent and a
  // Story create returns no id to look up, so a create that dies with an
  // unknown outcome is reported instead of run again.
  attempting?: boolean;
  confirmed?: boolean;
  // ids the creates returned
  spotlightId?: string;
  savedStoryId?: string;
};

export const totalSteps = (data: SnapchatPendingData) =>
  data.postType === 'story' ? data.mediaIds.length : 1;

export type SnapchatCreateRequest = { path: string; body: any };

// The create call of the next step.
export const nextCreateRequest = (
  data: SnapchatPendingData
): SnapchatCreateRequest => {
  const base = `/v1/public_profiles/${encodeURIComponent(data.profileId)}`;

  if (data.postType === 'spotlight') {
    const description = (data.description || '').trim();
    return {
      path: `${base}/spotlights`,
      body: {
        media_id: data.mediaIds[0],
        locale: data.locale || 'en_US',
        skip_save_to_profile: !!data.skipSaveToProfile,
        ...(description
          ? { description: description.slice(0, SPOTLIGHT_DESCRIPTION_MAX) }
          : {}),
      },
    };
  }

  if (data.postType === 'saved_story') {
    return {
      path: `${base}/saved_stories`,
      body: {
        saved_stories: [
          {
            title: (data.title || '').trim().slice(0, SAVED_STORY_TITLE_MAX),
            snap_sources: data.mediaIds.map((media_id) => ({ media_id })),
          },
        ],
      },
    };
  }

  return {
    path: `${base}/stories`,
    body: { media_id: data.mediaIds[data.done] },
  };
};

// Snap answers 200 with request_status ERROR (or a sub_request_status ERROR
// inside a list) for refused requests: the message to show, or undefined.
export const snapError = (json: any): string | undefined => {
  if (!json || typeof json !== 'object') {
    return undefined;
  }
  const sub = [
    ...(json.saved_stories || []),
    ...(json.public_profiles || []),
    ...(json.spotlights || []),
  ].find((s: any) => s?.sub_request_status === 'ERROR');

  if (json.request_status === 'ERROR' || sub) {
    return (
      json.display_message ||
      sub?.sub_request_error_reason ||
      json.debug_message ||
      json.error_code ||
      'Snapchat refused the request'
    );
  }
  return undefined;
};

export const profileUrl = (username: string) =>
  username ? `https://www.snapchat.com/add/${encodeURIComponent(username)}` : '';

// postId is stored as "<type>:<id>" so postAnalytics knows which stats
// endpoint the id belongs to. A Story create returns no id: the first media
// id stands in for it.
export const releaseOf = (data: SnapchatPendingData) => {
  if (data.postType === 'spotlight' && data.spotlightId) {
    return {
      postId: `spotlight:${data.spotlightId}`,
      releaseURL: `https://www.snapchat.com/spotlight/${encodeURIComponent(
        data.spotlightId
      )}`,
    };
  }
  if (data.postType === 'saved_story' && data.savedStoryId) {
    return {
      postId: `saved_story:${data.savedStoryId}`,
      releaseURL: profileUrl(data.username),
    };
  }
  return {
    postId: `story:${data.mediaIds[0] || ''}`,
    releaseURL: profileUrl(data.username),
  };
};

export const parsePostId = (
  postId: string
): { type: SnapchatPostType; id: string } | undefined => {
  const at = (postId || '').indexOf(':');
  if (at < 1) {
    return undefined;
  }
  const type = postId.slice(0, at);
  const id = postId.slice(at + 1);
  if (!id || !['story', 'spotlight', 'saved_story'].includes(type)) {
    return undefined;
  }
  return { type: type as SnapchatPostType, id };
};

// ------------------------------------------------------------------ stats

// Sums one stats field over a Public Profile stats response, per day.
// Response: assets[].timeseries[].{start_time, fields[].{field.field_name,
// stats[].value}}.
export const statsByDay = (json: any, field: string) => {
  const days = new Map<string, number>();
  for (const asset of json?.assets || []) {
    for (const point of asset?.timeseries || []) {
      const date = String(point?.start_time || '').slice(0, 10);
      for (const f of point?.fields || []) {
        if (f?.field?.field_name !== field) {
          continue;
        }
        const value = (f.stats || []).reduce(
          (all: number, s: any) =>
            all + (s?.dimension_breakdown ? 0 : Number(s?.value) || 0),
          0
        );
        days.set(date, (days.get(date) || 0) + value);
      }
    }
  }
  return [...days]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, total]) => ({ date, total: String(total) }));
};

export const hasStatsField = (json: any, field: string) =>
  (json?.assets || []).some((a: any) =>
    (a?.timeseries || []).some((p: any) =>
      (p?.fields || []).some((f: any) => f?.field?.field_name === field)
    )
  );

// Stats dates: UTC "yyyy-mm-ddT00:00:00", within the past 90 days.
export const statsDate = (d: Date) =>
  `${d.toISOString().slice(0, 10)}T00:00:00`;
