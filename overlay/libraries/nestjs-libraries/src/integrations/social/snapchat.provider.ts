// Snapchat Public Profile provider (Combo Rival, comborivals/postiz-build).
//
// Posts to a Snapchat Public Profile through Snap's Public Profile API:
// - Story: each photo or video of the post becomes a Snap on the public Story,
//   with the text of the post as its caption, an optional link (and sticker)
//   and how long the Story stays up.
// - Spotlight: one video submitted to Spotlight, the text as its description
//   (hashtags included), optional link, locale, and whether it shows on the
//   profile.
// - Saved Story: one Saved Story on the profile made of every photo and video
//   of the post, in order, with a title.
// Channel analytics read the profile's daily stats.
//
// The API is allowlist-only: Snap must approve the OAuth app (created in Ads
// Manager → Business Details) before any call works. Env: SNAPCHAT_CLIENT_ID,
// SNAPCHAT_CLIENT_SECRET. Request bodies and answers are built and read by the
// tested helpers in snapchat.api.ts.
import {
  AnalyticsData,
  AuthTokenDetails,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import {
  BadBody,
  RefreshToken,
  SocialAbstract,
  ValidityMedia,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { getSsrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { Integration } from '@prisma/client';
import { SnapchatDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/snapchat.dto';
import {
  SNAP_API,
  SNAP_MAX_IMAGE_HEIGHT,
  SNAP_MAX_IMAGE_WIDTH,
  SNAP_MAX_MEDIA_BYTES,
  SNAP_MAX_PARTS,
  SNAP_SCOPES,
  SNAP_TOKEN_URL,
  SnapchatSettings,
  apiUrl,
  describeSnapFailure,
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
  spotlightBody,
  splitParts,
  statsQuery,
  storyBody,
  tokenRequestBody,
} from '@gitroom/nestjs-libraries/integrations/social/snapchat.api';

const PROFILE_STATS: { field: string; label: string }[] = [
  { field: 'VIEWS', label: 'Views' },
  { field: 'STORY_VIEWS', label: 'Story views' },
  { field: 'SPOTLIGHT_VIEWS', label: 'Spotlight views' },
  { field: 'PROFILE_VIEWS', label: 'Profile views' },
  { field: 'SUBSCRIBERS_GAINED', label: 'New subscribers' },
  { field: 'SHARES', label: 'Shares' },
];

export class SnapchatProvider extends SocialAbstract implements SocialProvider {
  identifier = 'snapchat';
  name = 'Snapchat';
  isBetweenSteps = false;
  editor = 'normal' as const;
  scopes = SNAP_SCOPES;
  dto = SnapchatDto;
  toolTip = 'Snapchat Public Profile: Story, Spotlight and Saved Stories';

  maxLength(_additionalSettings?: any, settings?: any) {
    return maxLengthFor(settings);
  }

  private redirectUri(refresh?: string) {
    return `${process.env.FRONTEND_URL}/integrations/social/snapchat${
      refresh ? `?refresh=${refresh}` : ''
    }`;
  }

  private client() {
    return {
      id: process.env.SNAPCHAT_CLIENT_ID!,
      secret: process.env.SNAPCHAT_CLIENT_SECRET!,
    };
  }

  public override handleErrors(body: string, status: number) {
    return snapErrorFor(body, status);
  }

  // -------------------------------------------------------------------------
  // OAuth

  async generateAuthUrl() {
    const state = makeSecureId(32);
    return {
      url: authorizeUrl({
        clientId: this.client().id,
        redirectUri: this.redirectUri(),
        state,
        scopes: this.scopes,
      }),
      codeVerifier: makeSecureId(10),
      state,
    };
  }

  async authenticate(params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }): Promise<AuthTokenDetails> {
    const token = parseToken(
      await (
        await this.fetch(SNAP_TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: tokenRequestBody({
            grant: 'code',
            code: params.code,
            redirectUri: this.redirectUri(params.refresh),
          }, this.client()),
        })
      ).json()
    );

    const profile = await this.myProfile(token.accessToken, token.scopes);

    return {
      id: profile.id,
      name: profile.name,
      username: profile.username,
      picture: profile.picture,
      accessToken: token.accessToken,
      refreshToken: token.refreshToken,
      expiresIn: token.expiresIn,
      scopes: token.scopes,
    };
  }

  async refreshToken(refreshToken: string): Promise<AuthTokenDetails> {
    const token = parseToken(
      await (
        await this.fetch(SNAP_TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: tokenRequestBody({
            grant: 'refresh',
            refreshToken,
            redirectUri: this.redirectUri(),
          }, this.client()),
        })
      ).json()
    );

    const profile = await this.myProfile(token.accessToken, token.scopes);

    return {
      id: profile.id,
      name: profile.name,
      username: profile.username,
      picture: profile.picture,
      accessToken: token.accessToken,
      // Snap doesn't say whether refresh tokens rotate: keep the old one when
      // none comes back
      refreshToken: token.refreshToken || refreshToken,
      expiresIn: token.expiresIn,
    };
  }

  // The profile lookup right after sign-in. It calls Snap directly (not
  // this.fetch) so that a refusal is written to the logs in full: endpoint,
  // HTTP status, Snap's error and request id, scopes and body. The access
  // token is never logged.
  private async myProfile(accessToken: string, scopesGranted?: string[]) {
    const url = `${SNAP_API}/v1/public_profiles/my_profile`;
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
        dispatcher: getSsrfSafeDispatcher(),
      } as any);
      const body = await response.text();
      const describe = (problem?: string) =>
        describeSnapFailure({
          method: 'GET',
          url,
          status: response.status,
          statusText: response.statusText,
          headers: Object.fromEntries(response.headers.entries()),
          body,
          scopesRequested: this.scopes,
          scopesGranted,
          problem,
        });

      if (response.status === 200) {
        try {
          return parseMyProfile(JSON.parse(body));
        } catch (err) {
          const detail = describe((err as Error).message);
          console.error(`[snapchat] profile lookup failed: ${detail}`);
          throw new BadBody(this.identifier, body, body, detail);
        }
      }

      const detail = describe(`attempt ${attempt} of 3`);
      console.error(`[snapchat] profile lookup failed: ${detail}`);
      if ((response.status === 429 || response.status >= 500) && attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        continue;
      }
      if (response.status === 401) {
        throw new RefreshToken(this.identifier, body, body, detail);
      }
      throw new BadBody(this.identifier, body, body, detail);
    }
  }

  // -------------------------------------------------------------------------
  // Validation

  override async checkValidity(
    posts: Array<ValidityMedia[]>,
    settings: any
  ): Promise<string | true> {
    const [main = []] = posts;
    const problem = settingsProblem(settings || {}, '', main);
    if (problem) {
      return problem;
    }
    for (const media of main) {
      if (mediaKind(media.path) === 'IMAGE') {
        const { width, height } = await this.getImageDimensions(media.path);
        if (width > SNAP_MAX_IMAGE_WIDTH || height > SNAP_MAX_IMAGE_HEIGHT) {
          return `Snapchat photos are at most ${SNAP_MAX_IMAGE_WIDTH}×${SNAP_MAX_IMAGE_HEIGHT} pixels`;
        }
      }
    }
    return true;
  }

  // -------------------------------------------------------------------------
  // Posting

  private async uploadMedia(
    profileId: string,
    accessToken: string,
    path: string,
    index: number
  ): Promise<string> {
    const data = await this.readOrFetch(path);
    if (data.length > SNAP_MAX_MEDIA_BYTES) {
      throw new BadBody(
        this.identifier,
        JSON.stringify({ size: data.length }),
        '{}',
        'Snapchat takes files up to 1 GB'
      );
    }

    const { encrypted, key, iv } = encryptMedia(data);
    const parts = splitParts(encrypted);
    if (parts.length > SNAP_MAX_PARTS) {
      throw new BadBody(
        this.identifier,
        JSON.stringify({ parts: parts.length }),
        '{}',
        'This file is too large for a Snapchat upload'
      );
    }

    const created = parseCreateMedia(
      await (
        await this.fetch(
          `${SNAP_API}/v1/public_profiles/${encodeURIComponent(profileId)}/media`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(
              createMediaBody({
                type: mediaKind(path),
                name: `postiz-${Date.now()}-${index}`,
                key,
                iv,
              })
            ),
          },
          this.identifier
        )
      ).json()
    );

    for (let i = 0; i < parts.length; i++) {
      const form = new FormData();
      form.append('action', 'ADD');
      form.append('part_number', String(i + 1));
      form.append('file', new Blob([parts[i]]), `part${i + 1}`);
      await this.fetch(
        apiUrl(created.addPath),
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}` },
          body: form,
        },
        this.identifier
      );
    }

    const finalize = new FormData();
    finalize.append('action', 'FINALIZE');
    await this.fetch(
      apiUrl(created.finalizePath),
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        body: finalize,
      },
      this.identifier
    );

    return created.mediaId;
  }

  private async postJson(accessToken: string, url: string, body: any) {
    return (
      await this.fetch(
        url,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        },
        this.identifier
      )
    ).json();
  }

  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails<SnapchatSettings>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [first] = postDetails;
    const settings: SnapchatSettings = first.settings || {};
    const type = settings.post_type || 'story';
    const text = plainText(first.message);
    const media = first.media || [];

    const problem = settingsProblem(settings, text, media);
    if (problem) {
      throw new BadBody(this.identifier, JSON.stringify({ problem }), '{}', problem);
    }

    const base = `${SNAP_API}/v1/public_profiles/${encodeURIComponent(id)}`;
    const releaseURL = profileUrl(integration.profile || id);

    const mediaIds: string[] = [];
    for (let i = 0; i < media.length; i++) {
      mediaIds.push(await this.uploadMedia(id, accessToken, media[i].path, i));
    }

    if (type === 'spotlight') {
      const json = await this.postJson(
        accessToken,
        `${base}/spotlights`,
        spotlightBody(mediaIds[0], settings, text)
      );
      const spotlightId = json?.spotlight_id ? String(json.spotlight_id) : mediaIds[0];
      if (settings.shown_on_profile === false && json?.spotlight_id) {
        await this.fetch(
          `${base}/spotlights/${encodeURIComponent(spotlightId)}/profile_visibility`,
          {
            method: 'PATCH',
            headers: {
              Authorization: `Bearer ${accessToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ shown_on_profile: false }),
          },
          this.identifier
        );
      }
      return [{ id: first.id, postId: spotlightId, releaseURL, status: 'posted' }];
    }

    if (type === 'saved_story') {
      const json = await this.postJson(
        accessToken,
        `${base}/saved_stories`,
        savedStoryBody(savedStoryTitle(settings, text), mediaIds)
      );
      return [
        {
          id: first.id,
          postId: parseSavedStoryId(json) || mediaIds[0],
          releaseURL,
          status: 'posted',
        },
      ];
    }

    // Story: one Snap per photo or video, in order. The caption goes on each.
    for (const mediaId of mediaIds) {
      await this.postJson(accessToken, `${base}/stories`, storyBody(mediaId, settings, text));
    }
    // Snap answers a Story post with no id, so the first media id stands in
    return [{ id: first.id, postId: mediaIds[0], releaseURL, status: 'posted' }];
  }

  // -------------------------------------------------------------------------
  // Analytics

  analyticsDays() {
    return [7, 30, 90];
  }

  async analytics(
    id: string,
    accessToken: string,
    date: number
  ): Promise<AnalyticsData[]> {
    // Snap serves daily stats for the past 90 days only
    const days = Math.min(date, 89);
    const end = new Date();
    const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
    const out: AnalyticsData[] = [];

    // One field per call: a field Snap doesn't serve for profiles fails the
    // whole request, so asking separately keeps the others
    for (const { field, label } of PROFILE_STATS) {
      try {
        const response = await fetch(
          `${SNAP_API}/v1/public_profiles/${encodeURIComponent(id)}/stats?${statsQuery({
            assetType: 'PROFILE',
            fields: [field],
            start,
            end,
          })}`,
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (!response.ok) {
          continue;
        }
        const series = parseDailyStats(await response.json())[field];
        if (series?.length) {
          out.push({ label, data: series, percentageChange: 0, aggregation: 'sum' });
        }
      } catch {
        continue;
      }
    }
    return out;
  }
}
