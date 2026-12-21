import {
  AnalyticsData,
  AuthTokenDetails,
  PendingCheckResponse,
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
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { SnapchatDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/snapchat.dto';
import { Rules } from '@gitroom/nestjs-libraries/chat/rules.description.decorator';
import { DashboardFunction } from '@gitroom/nestjs-libraries/integrations/dashboard.function.decorator';
import { timer } from '@gitroom/helpers/utils/timer';
import { Integration } from '@prisma/client';
import {
  checkSnapchatMedia,
  encryptionFields,
  hasStatsField,
  isVideoPath,
  newEncryption,
  nextCreateRequest,
  parsePostId,
  partRanges,
  postTypeOf,
  profileUrl,
  releaseOf,
  SNAP_ACCOUNTS,
  SNAP_ADS_API,
  SNAP_BUSINESS_API,
  SnapchatPartEncryptor,
  SnapchatPendingData,
  snapError,
  SPOTLIGHT_DESCRIPTION_MAX,
  statsByDay,
  statsDate,
  totalSteps,
} from '@gitroom/nestjs-libraries/integrations/social/snapchat/snapchat.logic';

// Snapchat through Snap's Public Profile API (comborivals/postiz-build).
// One channel is one Public Profile: the login (a Snap Business user) picks
// which of the profiles it manages to connect. Posts are a Story (one snap
// per photo / video), a Spotlight (one video, the text is its description) or
// a new Saved Story (titled, the snaps in order).
//
// Needs an OAuth app made in Snap Business Manager (not the Snap Kit developer
// portal) whose client id Snap has allowlisted for the Public Profile API:
// SNAPCHAT_CLIENT_ID / SNAPCHAT_CLIENT_SECRET, redirect URI
// <FRONTEND_URL>/integrations/social/snapchat.

type SnapProfile = {
  id: string;
  organization_id?: string;
  display_name?: string;
  snap_user_name?: string;
  subscriber_count?: number | string;
  logo_urls?: {
    original_logo_url?: string;
    manage_profile_logo_url?: string;
    mega_profile_logo_url?: string;
  };
};

const PROFILE_SCOPE = 'snapchat-profile-api';
// lists the organizations of the login (/v1/me/organizations), whose
// profiles it can then post to
const MARKETING_SCOPE = 'snapchat-marketing-api';

@Rules(
  'Snapchat needs at least one photo or video. Choose the type in the settings: "story" posts every photo/video as a snap of the public Story (the text is not used), ' +
    '"spotlight" needs exactly one .mp4 video of 6-60 seconds (at least 540x960) and uses the text as its description (up to 160 characters, hashtags allowed), ' +
    '"saved_story" creates a titled Saved Story of the photos/videos in order (5 minutes in all). Videos must be .mp4 (Story: 5-60 seconds), photos .jpg or .png.'
)
export class SnapchatProvider extends SocialAbstract implements SocialProvider {
  identifier = 'snapchat';
  name = 'Snapchat';
  isBetweenSteps = true;
  scopes = [PROFILE_SCOPE, MARKETING_SCOPE];
  editor = 'normal' as const;
  dto = SnapchatDto;
  convertToJPEG = true;
  // Snap allows 10 requests a second per token: keep a few posts at once
  override maxConcurrentJob = 3;
  // finalizePost makes exactly one create call, and a token Snap rejects on
  // it means the create did not run: the activity refreshes and repeats it
  refreshRepeat = true;

  maxLength() {
    // only a Spotlight's description is sent, Stories take no caption
    return SPOTLIGHT_DESCRIPTION_MAX;
  }

  override async checkValidity(
    posts: Array<ValidityMedia[]>,
    settings: any
  ): Promise<string | true> {
    const [first, ...comments] = posts || [];
    if (comments.some((c) => (c || []).length)) {
      return 'Snapchat posts have no comments';
    }
    return checkSnapchatMedia(first || [], settings);
  }

  override handleErrors(
    body: string,
    status?: number
  ):
    | { type: 'refresh-token' | 'bad-body' | 'retry'; value: string }
    | undefined {
    if (
      status === 401 ||
      body.includes('invalid_token') ||
      body.includes('The access token expired')
    ) {
      return {
        type: 'refresh-token',
        value: 'Please reconnect your Snapchat profile.',
      };
    }

    if (status === 429) {
      return { type: 'retry', value: 'Snapchat rate limit reached.' };
    }

    if (body.includes('AUTHORIZATION_PERMISSION_DENIED') || status === 403) {
      return {
        type: 'bad-body',
        value:
          'Snapchat refused access to this public profile: the login must be a member of its organization with a role that can post, and the app must be allowlisted by Snap for the Public Profile API.',
      };
    }

    let display = '';
    try {
      const json = JSON.parse(body);
      display = json?.display_message || json?.debug_message || '';
    } catch (err) {
      display = '';
    }

    if (display) {
      return { type: 'bad-body', value: `Snapchat: ${display}` };
    }

    if (status && status >= 500) {
      return {
        type: 'retry',
        value: 'Snapchat had a temporary error, please try again.',
      };
    }

    return undefined;
  }

  // ------------------------------------------------------------------ auth

  private redirectUri() {
    return `${process.env.FRONTEND_URL}/integrations/social/snapchat`;
  }

  private async token(params: Record<string, string>) {
    const response = await fetch(`${SNAP_ACCOUNTS}/login/oauth2/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.SNAPCHAT_CLIENT_ID || '',
        client_secret: process.env.SNAPCHAT_CLIENT_SECRET || '',
        ...params,
      }),
    });
    const json: any = await response.json().catch(() => ({}));
    if (!response.ok || !json?.access_token) {
      throw new Error(
        `Snapchat token request failed: ${
          json?.error_description || json?.error || response.status
        }`
      );
    }
    return json as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
  }

  private async getJson(url: string, accessToken: string) {
    const json = await (
      await this.fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      })
    ).json();
    const error = snapError(json);
    if (error) {
      throw new BadBody('snapchat', JSON.stringify(json), '{}', error);
    }
    return json;
  }

  private async postJson(url: string, accessToken: string, body: any) {
    const json = await (
      await this.fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
    ).json();
    const error = snapError(json);
    if (error) {
      throw new BadBody(
        'snapchat',
        JSON.stringify(json),
        JSON.stringify(body),
        `Snapchat: ${error}`
      );
    }
    return json;
  }

  // The login: its Snap user id is the channel's root id
  private async me(accessToken: string) {
    try {
      const { me } = await (
        await fetch(`${SNAP_ADS_API}/v1/me`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })
      ).json();
      if (me?.id) {
        return {
          id: String(me.id),
          name: me.display_name || me.snapchat_username || 'Snapchat',
          username: me.snapchat_username || '',
          picture: me.bitmoji?.avatar_url || me.bitmoji_avatar_url || '',
        };
      }
    } catch (err) {
      /* falls back to the login's own profile */
    }

    const own = await this.myProfile(accessToken);
    if (!own) {
      throw new Error(
        'Snapchat did not return the account: check that the app is allowlisted for the Public Profile API'
      );
    }
    return {
      id: own.id,
      name: own.display_name || own.snap_user_name || 'Snapchat',
      username: own.snap_user_name || '',
      picture: this.logo(own),
    };
  }

  async generateAuthUrl() {
    const state = makeSecureId(6);
    return {
      url: `${SNAP_ACCOUNTS}/login/oauth2/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: process.env.SNAPCHAT_CLIENT_ID || '',
        redirect_uri: this.redirectUri(),
        scope: this.scopes.join(' '),
        state,
      }).toString()}`,
      codeVerifier: makeSecureId(10),
      state,
    };
  }

  async authenticate(params: { code: string; codeVerifier: string }) {
    const token = await this.token({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: this.redirectUri(),
    });

    if (token.scope) {
      this.checkScopes([PROFILE_SCOPE], token.scope);
    }

    const me = await this.me(token.access_token);

    return {
      id: me.id,
      name: me.name,
      accessToken: token.access_token,
      refreshToken: token.refresh_token || '',
      expiresIn: token.expires_in || 3600,
      picture: me.picture,
      username: me.username,
    };
  }

  async refreshToken(refreshToken: string): Promise<AuthTokenDetails> {
    const token = await this.token({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });

    // the channel's profile details come from reConnect
    const me = await this.me(token.access_token).catch(() => undefined);

    return {
      id: me?.id || '',
      name: me?.name || '',
      accessToken: token.access_token,
      refreshToken: token.refresh_token || refreshToken,
      expiresIn: token.expires_in || 3600,
      picture: me?.picture || '',
      username: me?.username || '',
    };
  }

  // -------------------------------------------------------------- profiles

  private logo(profile: SnapProfile) {
    return (
      profile.logo_urls?.manage_profile_logo_url ||
      profile.logo_urls?.original_logo_url ||
      profile.logo_urls?.mega_profile_logo_url ||
      ''
    );
  }

  private async myProfile(accessToken: string) {
    try {
      const { public_profile } = await (
        await fetch(`${SNAP_BUSINESS_API}/v1/public_profiles/my_profile`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })
      ).json();
      return public_profile?.id ? (public_profile as SnapProfile) : undefined;
    } catch (err) {
      return undefined;
    }
  }

  private async organizationProfiles(accessToken: string) {
    const profiles: SnapProfile[] = [];
    let organizations: string[] = [];
    try {
      const json = await (
        await fetch(`${SNAP_ADS_API}/v1/me/organizations`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        })
      ).json();
      organizations = (json?.organizations || [])
        .map((o: any) => o?.organization?.id)
        .filter(Boolean);
    } catch (err) {
      return profiles;
    }

    for (const organization of organizations) {
      let cursor = '';
      // a few pages at most: an organization rarely has hundreds of profiles
      for (let page = 0; page < 10; page++) {
        try {
          const json = await (
            await fetch(
              `${SNAP_BUSINESS_API}/v1/organizations/${encodeURIComponent(
                organization
              )}/public_profiles?limit=50${
                cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
              }`,
              { headers: { Authorization: `Bearer ${accessToken}` } }
            )
          ).json();
          for (const p of json?.public_profiles || []) {
            if (p?.public_profile?.id) {
              profiles.push(p.public_profile);
            }
          }
          cursor = json?.paging?.next_page_id || '';
        } catch (err) {
          cursor = '';
        }
        if (!cursor) {
          break;
        }
      }
    }
    return profiles;
  }

  // The public profiles the login can post to: its own profile and the
  // profiles of its organizations
  @DashboardFunction()
  async pages(accessToken: string) {
    const [own, organizations] = await Promise.all([
      this.myProfile(accessToken),
      this.organizationProfiles(accessToken),
    ]);
    const seen = new Set<string>();
    return [...(own ? [own] : []), ...organizations]
      .filter((p) => !seen.has(p.id) && !!seen.add(p.id))
      .map((p) => ({
        id: p.id,
        name: p.display_name || p.snap_user_name || 'Snapchat profile',
        username: p.snap_user_name || '',
        followers: Number(p.subscriber_count) || 0,
        picture: { data: { url: this.logo(p) } },
      }));
  }

  async fetchPageInformation(accessToken: string, data: { id: string }) {
    const json = await this.getJson(
      `${SNAP_BUSINESS_API}/v1/public_profiles/${encodeURIComponent(data.id)}`,
      accessToken
    );
    const profile: SnapProfile | undefined =
      json?.public_profiles?.[0]?.public_profile || json?.public_profile;
    if (!profile?.id) {
      throw new Error('Snapchat public profile not found');
    }
    return {
      id: profile.id,
      name: profile.display_name || profile.snap_user_name || 'Snapchat',
      access_token: accessToken,
      picture: this.logo(profile),
      username: profile.snap_user_name || '',
    };
  }

  async reConnect(
    id: string,
    requiredId: string,
    accessToken: string
  ): Promise<Omit<AuthTokenDetails, 'refreshToken' | 'expiresIn'>> {
    const information = await this.fetchPageInformation(accessToken, {
      id: requiredId,
    });
    return {
      id: information.id,
      name: information.name,
      accessToken: information.access_token,
      picture: information.picture,
      username: information.username,
    };
  }

  // ----------------------------------------------------------------- media

  // Create Media -> ADD every encrypted part -> FINALIZE. The media is only
  // usable by the profile and expires after 24 hours if never posted.
  private async uploadMedia(
    accessToken: string,
    profileId: string,
    path: string,
    index: number
  ): Promise<string> {
    const size = await this.mediaSize(path, 'snapchat');
    let ranges: Array<{ start: number; end: number }>;
    try {
      ranges = partRanges(size);
    } catch (err: any) {
      throw new BadBody(
        'snapchat',
        JSON.stringify({ size }),
        '{}',
        err?.message || 'Invalid media'
      );
    }

    const encryption = newEncryption();
    const created = await this.postJson(
      `${SNAP_BUSINESS_API}/v1/public_profiles/${encodeURIComponent(
        profileId
      )}/media`,
      accessToken,
      {
        type: isVideoPath(path) ? 'VIDEO' : 'IMAGE',
        name: `postiz-${Date.now()}-${index + 1}`,
        ...encryptionFields(encryption),
      }
    );

    if (!created?.media_id || !created?.add_path || !created?.finalize_path) {
      throw new BadBody(
        'snapchat',
        JSON.stringify(created),
        '{}',
        'Snapchat did not accept the media upload'
      );
    }

    const encryptor = new SnapchatPartEncryptor(encryption);
    for (let i = 0; i < ranges.length; i++) {
      const { start, end } = ranges[i];
      const plain = await this.mediaChunk(path, start, end, 'snapchat');
      const part = encryptor.part(plain, i === ranges.length - 1);

      const form = new FormData();
      form.append('action', 'ADD');
      form.append('part_number', String(i + 1));
      form.append('file', new Blob([part]), `part-${i + 1}`);
      await this.multipart(
        `${SNAP_BUSINESS_API}${created.add_path}`,
        accessToken,
        form
      );
    }

    const finalize = new FormData();
    finalize.append('action', 'FINALIZE');
    await this.multipart(
      `${SNAP_BUSINESS_API}${created.finalize_path}`,
      accessToken,
      finalize
    );

    return String(created.media_id);
  }

  private async multipart(url: string, accessToken: string, form: FormData) {
    const json = await (
      await this.fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form,
      })
    ).json();
    const error = snapError(json);
    if (error) {
      throw new BadBody(
        'snapchat',
        JSON.stringify(json),
        '{}',
        `Snapchat: ${error}`
      );
    }
    return json;
  }

  // ---------------------------------------------------------------- publish

  // Uploads the media only: nothing is visible on Snapchat until finalizePost
  // creates the Story snaps, the Spotlight or the Saved Story.
  async postPending(
    id: string,
    accessToken: string,
    postDetails: PostDetails<SnapchatDto>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [post] = postDetails;
    const settings = post?.settings || ({} as SnapchatDto);
    const media = post?.media || [];

    const valid = checkSnapchatMedia(media, settings);
    if (valid !== true) {
      throw new BadBody('snapchat', '{}', '{}', valid);
    }

    const mediaIds: string[] = [];
    for (let i = 0; i < media.length; i++) {
      mediaIds.push(await this.uploadMedia(accessToken, id, media[i].path, i));
    }

    const pendingData: SnapchatPendingData = {
      postType: postTypeOf(settings),
      profileId: id,
      username: integration?.profile || '',
      mediaIds,
      description: post.message || '',
      locale: settings.locale || 'en_US',
      skipSaveToProfile: !!settings.skip_save_to_profile,
      title: settings.title || '',
      done: 0,
    };

    return [
      {
        id: post.id,
        postId: '',
        releaseURL: '',
        status: 'pending',
        pendingData,
      },
    ];
  }

  override async checkPostStatus(
    accessToken: string,
    pendingData: SnapchatPendingData
  ): Promise<PendingCheckResponse> {
    // A witnessed create died without reporting its result: Snap gives no
    // way to tell whether it went through, so never run it again.
    if (pendingData.attempting && pendingData.confirmed) {
      const total = totalSteps(pendingData);
      throw new BadBody(
        'snapchat',
        JSON.stringify({ done: pendingData.done, total }),
        '{}',
        total > 1
          ? `Snapchat may have already posted snap ${pendingData.done + 1} of ${total} (${pendingData.done} were posted), please check the profile before posting again to avoid duplicates`
          : 'Snapchat may have already published this post, please check the profile before posting again to avoid duplicates'
      );
    }

    return {
      status: 'ready',
      pendingData:
        pendingData.attempting && !pendingData.confirmed
          ? { ...pendingData, confirmed: true }
          : pendingData,
    };
  }

  override async finalizePost(
    accessToken: string,
    pendingData: SnapchatPendingData
  ): Promise<PendingCheckResponse> {
    if (!pendingData.attempting || !pendingData.confirmed) {
      // a read-only call first: an expired token fails here, before the
      // create is armed, instead of looking like an interrupted create
      await this.getJson(
        `${SNAP_BUSINESS_API}/v1/public_profiles/${encodeURIComponent(
          pendingData.profileId
        )}`,
        accessToken
      );
      return {
        status: 'pending',
        pendingData: { ...pendingData, attempting: true, confirmed: false },
      };
    }

    const total = totalSteps(pendingData);
    const request = nextCreateRequest(pendingData);
    let json: any;
    try {
      json = await this.postJson(
        `${SNAP_BUSINESS_API}${request.path}`,
        accessToken,
        request.body
      );
    } catch (err) {
      if (err instanceof BadBody && pendingData.done > 0) {
        throw new BadBody(
          'snapchat',
          JSON.stringify({ done: pendingData.done, total }),
          '{}',
          `${err.message} (snap ${pendingData.done + 1} of ${total}: the first ${pendingData.done} were posted to the Story)`
        );
      }
      throw err;
    }

    const next: SnapchatPendingData = {
      ...pendingData,
      done: pendingData.done + 1,
      ...(json?.spotlight_id ? { spotlightId: String(json.spotlight_id) } : {}),
      ...(json?.saved_stories?.[0]?.saved_story?.id
        ? { savedStoryId: String(json.saved_stories[0].saved_story.id) }
        : {}),
    };

    if (next.done < total) {
      // arm the next snap right away: the create that just went through
      // proved the token, and the check that follows witnesses the arm
      return {
        status: 'pending',
        pendingData: { ...next, attempting: true, confirmed: false },
      };
    }

    return { status: 'completed', ...releaseOf(next) };
  }

  // Workflows before v1.0.6 call post() and wait for it: same steps, in one
  // activity.
  async post(
    id: string,
    accessToken: string,
    postDetails: PostDetails<SnapchatDto>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [response] = await this.postPending(
      id,
      accessToken,
      postDetails,
      integration
    );
    let pendingData: SnapchatPendingData = response.pendingData;

    for (let i = 0; i < 4 * totalSteps(pendingData) + 4; i++) {
      const check = await this.checkPostStatus(accessToken, pendingData);
      const result =
        check.status === 'completed'
          ? check
          : await this.finalizePost(accessToken, check.pendingData);
      if (result.status === 'completed') {
        return [
          {
            id: response.id,
            postId: result.postId,
            releaseURL: result.releaseURL,
            status: 'success',
          },
        ];
      }
      pendingData = result.pendingData;
      await timer(500);
    }

    throw new BadBody(
      'snapchat',
      '{}',
      '{}',
      'Snapchat could not finish the post, please check the profile'
    );
  }

  // -------------------------------------------------------------- analytics

  analyticsDays() {
    return [7, 30];
  }

  async analytics(
    id: string,
    accessToken: string,
    date: number
  ): Promise<AnalyticsData[]> {
    // stats exist for the past 90 days only
    const end = new Date();
    const start = new Date(end.getTime() - Math.min(date, 89) * 86400000);
    const json = await this.getJson(
      `${SNAP_BUSINESS_API}/v1/public_profiles/${encodeURIComponent(
        id
      )}/stats?assetType=PROFILE&granularity=DAY&startTime=${statsDate(
        start
      )}&endTime=${statsDate(end)}`,
      accessToken
    );

    const metrics: Array<[string, string]> = [
      ['VIEWS', 'Views'],
      ['PROFILE_VIEWS', 'Profile views'],
      ['SUBSCRIBERS_GAINED', 'Subscribers gained'],
      ['STORY_VIEWS', 'Story views'],
      ['SPOTLIGHT_VIEWS', 'Spotlight views'],
      ['SAVED_STORY_VIEWS', 'Saved Story views'],
      ['SHARES', 'Shares'],
      ['SCREENSHOTS', 'Screenshots'],
    ];

    return metrics
      .filter(([field]) => hasStatsField(json, field))
      .map(([field, label]) => ({
        label,
        aggregation: 'sum' as const,
        percentageChange: 0,
        data: statsByDay(json, field),
      }));
  }

  async postAnalytics(
    integrationId: string,
    accessToken: string,
    postId: string
  ): Promise<AnalyticsData[]> {
    const parsed = parsePostId(postId);
    // a Story create returns no id to read stats with
    if (!parsed || parsed.type === 'story') {
      return [];
    }

    const base = `${SNAP_BUSINESS_API}/v1/public_profiles/${encodeURIComponent(
      integrationId
    )}`;
    const path =
      parsed.type === 'spotlight'
        ? `${base}/spotlights/${encodeURIComponent(parsed.id)}/stats`
        : `${base}/saved_stories/${encodeURIComponent(parsed.id)}/stats`;

    const metrics: Array<[string, string]> =
      parsed.type === 'spotlight'
        ? [
            ['SPOTLIGHT_VIEWS', 'Views'],
            ['SPOTLIGHT_UNIQUES', 'Unique viewers'],
            ['SPOTLIGHT_SHARES', 'Shares'],
            ['SPOTLIGHT_FAVORITES', 'Favorites'],
            ['SPOTLIGHT_SUBSCRIBES', 'Subscribes'],
          ]
        : [
            ['SAVED_STORY_VIEWS', 'Views'],
            ['SAVED_STORY_UNIQUES', 'Unique viewers'],
            ['SAVED_STORY_FAVORITES', 'Favorites'],
            ['SAVED_STORY_SUBSCRIBES', 'Subscribes'],
          ];

    try {
      const json = await this.getJson(path, accessToken);
      const today = new Date().toISOString().slice(0, 10);
      return metrics
        .filter(([field]) => hasStatsField(json, field))
        .map(([field, label]) => ({
          label,
          percentageChange: 0,
          data: [
            {
              date: today,
              total: String(
                statsByDay(json, field).reduce(
                  (all, d) => all + Number(d.total),
                  0
                )
              ),
            },
          ],
        }));
    } catch (err) {
      if (err instanceof RefreshToken) {
        throw err;
      }
      return [];
    }
  }

  // URL of a post connected by hand
  async releaseUrl(
    accessToken: string,
    releaseId: string,
    integration: Integration
  ) {
    const parsed = parsePostId(releaseId);
    if (parsed?.type === 'spotlight') {
      return `https://www.snapchat.com/spotlight/${encodeURIComponent(
        parsed.id
      )}`;
    }
    return profileUrl(integration.profile || '') || undefined;
  }
}
