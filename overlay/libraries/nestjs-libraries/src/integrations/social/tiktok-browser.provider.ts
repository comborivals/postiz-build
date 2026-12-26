// TikTok (browser) provider (Combo Rival, comborivals/postiz-build).
//
// Posts one MP4 to TikTok, always for everyone, by calling a separate private
// service that publishes the video. There is no TikTok login or API here:
// connecting only asks the service which account is logged in. The `tiktok`
// channels (TikTok's API) are separate and unchanged. Env: TIKTOK_POSTER_URL,
// TIKTOK_POSTER_TOKEN, and optionally TIKTOK_LOGIN_URL, shown when TikTok
// wants a login. Calls and their meaning: tiktok-browser.api.ts.
import {
  AuthTokenDetails,
  PendingCheckResponse,
  PostDetails,
  PostResponse,
  SocialProvider,
} from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';
import {
  BadBody,
  PublishedWithError,
  SocialAbstract,
  ValidityMedia,
} from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { makeSecureId } from '@gitroom/nestjs-libraries/services/make.secure.id';
import { Context } from '@temporalio/activity';
import { Integration } from '@prisma/client';
import { TiktokBrowserDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/tiktok.browser.dto';
import {
  CAPTION_MAX,
  Failure,
  LOGIN_CHECK_SECONDS,
  STORED_TOKEN,
  TiktokBrowserSettings,
  checkLogin,
  connectAccount,
  jobBody,
  jobStatus,
  plainCaption,
  sendJob,
  videoProblem,
} from '@gitroom/nestjs-libraries/integrations/social/tiktok-browser.api';

// Editing or deleting a post ends its workflow, but not a publish step that is
// waiting for the service: the heartbeat's answer cancels it, and it must not
// send the old version afterwards
function workflowGone() {
  try {
    return Context.current().cancellationSignal.aborted;
  } catch {
    return false;
  }
}

export class TiktokBrowserProvider extends SocialAbstract implements SocialProvider {
  identifier = 'tiktok-browser';
  name = 'TikTok (browser)';
  isBetweenSteps = false;
  editor = 'normal' as const;
  scopes: string[] = [];
  dto = TiktokBrowserDto;
  toolTip = 'Public TikTok videos, posted by our own service';
  // the daily login check: see refreshToken
  refreshCron = true;

  maxLength() {
    return CAPTION_MAX;
  }

  // The post activity hands over the stored content through this (patch 0006),
  // in place of upstream's sanitiser
  captionFromContent(content: string) {
    return plainCaption(content);
  }

  // -------------------------------------------------------------------------
  // Connecting

  // There is no outside login: the "authorization page" is Postiz's own return
  // page, which then runs authenticate with this state
  async generateAuthUrl() {
    const state = makeSecureId(32);
    return {
      url: `${process.env.FRONTEND_URL}/integrations/social/tiktok-browser?code=connect&state=${state}`,
      codeVerifier: makeSecureId(10),
      state,
    };
  }

  private channel(account: string): AuthTokenDetails {
    return {
      id: account ? `tiktok-browser-${account}` : '',
      name: account,
      username: account,
      picture: '',
      accessToken: STORED_TOKEN,
      refreshToken: STORED_TOKEN,
      expiresIn: LOGIN_CHECK_SECONDS,
    };
  }

  // A string is shown to the person connecting as the reason
  async authenticate(_params: {
    code: string;
    codeVerifier: string;
    refresh?: string;
  }): Promise<AuthTokenDetails | string> {
    const result = await connectAccount();
    return 'error' in result ? result.error : this.channel(result.account);
  }

  // Runs once a day (refreshCron). Throwing marks the channel and notifies.
  // Postiz keeps the channel's id and name on a refresh, so none is needed.
  async refreshToken(_refreshToken: string): Promise<AuthTokenDetails> {
    const problem = await checkLogin();
    if (problem) {
      throw new Error(problem);
    }
    return this.channel('');
  }

  refreshErrorMessage(err: any): string | undefined {
    return err?.message;
  }

  // -------------------------------------------------------------------------
  // Posting

  override async checkValidity(
    posts: Array<ValidityMedia[]>,
    _settings: any
  ): Promise<string | true> {
    const [main = []] = posts;
    return videoProblem(main) || true;
  }

  // Never RefreshToken: Postiz would tell the owner the post may be live
  private failure(result: Failure): Error {
    if (result.kind === 'retry') {
      return new Error(result.message);
    }
    return new BadBody(
      this.identifier,
      JSON.stringify({ problem: result.message }),
      '{}',
      result.message
    );
  }

  async postPending(
    _id: string,
    _accessToken: string,
    postDetails: PostDetails<TiktokBrowserSettings>[],
    integration: Integration
  ): Promise<PostResponse[]> {
    const [first] = postDetails;
    // already the caption: see captionFromContent
    const caption = first.message || '';
    const problem =
      videoProblem(first.media) ||
      (caption.length > CAPTION_MAX
        ? `The text is longer than ${CAPTION_MAX} characters`
        : undefined);
    if (problem) {
      throw this.failure({ kind: 'reject', message: problem });
    }

    const result = await sendJob(
      jobBody(first.id, first.media![0].path, caption, first.settings || {}),
      integration.profile || '',
      { cancelled: workflowGone }
    );
    // the post ends in error, and keeps the link of what is on TikTok
    if (result.kind === 'live') {
      throw new PublishedWithError(
        this.identifier,
        first.id,
        result.postId,
        result.releaseURL,
        result.message
      );
    }
    if (result.kind !== 'pending') {
      throw this.failure(result);
    }
    return [
      {
        id: first.id,
        postId: first.id,
        releaseURL: '',
        status: 'pending',
        pendingData: { id: first.id },
      },
    ];
  }

  // Only post workflows older than postPending call this; no run of this
  // channel can be on one
  async post(
    _id: string,
    _accessToken: string,
    _postDetails: PostDetails<TiktokBrowserSettings>[],
    _integration: Integration
  ): Promise<PostResponse[]> {
    throw this.failure({
      kind: 'reject',
      message: 'TikTok (browser) cannot publish this way. Nothing was sent.',
    });
  }

  override async checkPostStatus(
    _accessToken: string,
    pendingData: { id: string },
    integration: Integration
  ): Promise<PendingCheckResponse> {
    const result = await jobStatus(pendingData.id, integration.profile || '');
    if (result.kind === 'pending') {
      return { status: 'pending', pendingData };
    }
    if (result.kind === 'completed') {
      return {
        status: 'completed',
        postId: result.postId,
        releaseURL: result.releaseURL,
      };
    }
    throw this.failure(result);
  }
}
