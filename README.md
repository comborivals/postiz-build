# postiz-build

Builds [Postiz](https://github.com/gitroomhq/postiz-app) from a pinned upstream commit, the same
way upstream builds its release images (`Dockerfile.dev`, amd64 only), plus Combo Rival's
additions, into `ghcr.io/comborivals/postiz:<upstream commit>-cr.<this repo's short commit>`.

## Additions

- `overlay/` — new files, copied over the upstream checkout.
- `patches/*.patch` — changes to upstream files, applied in order with `git apply`.

Current additions:

- **Chunked upload over MCP** (December 2026): MCP tools `uploadStartTool`, `uploadChunkTool`,
  `uploadFinishTool`, so an agent can upload a file it holds without a public URL or the browser
  widget. Store and tests: `overlay/libraries/nestjs-libraries/src/upload/chunked.upload.store*.ts`;
  tools: `overlay/libraries/nestjs-libraries/src/chat/tools/upload.chunked.tools.ts`; registration:
  `patches/0001-register-chunked-upload-tools.patch`. The build runs the tests inside the image
  before pushing.

- **Upload ticket** (December 2026): MCP tool `createUploadTicketTool` returns a one-time URL
  `PUT /api/media-widget/direct/<ticket>` (raw file bytes as the body, no API key) for a script that
  holds the file. Valid 15 minutes, one request, the declared file only (size, sha256, sniffed type);
  saved to the organization that asked. This URL is outside Cloudflare Access by design (owner's
  decision, 2026-12-14); the ticket is the only credential and only its hash is stored (Redis).
  Logic and tests: `overlay/libraries/nestjs-libraries/src/upload/upload.ticket*.ts`; endpoint:
  `overlay/apps/backend/src/api/routes/media.direct.upload.controller.ts`; registration: patches 0002
  and 0003.

- **Edit a post's text over MCP** (December 2026): MCP tool `postContentTool` replaces the content
  of the main post of a scheduled (or draft) post in place, keeping its id, media, settings,
  comments and publish date, through the same service path as upstream's `postSettingsTool` and
  `postAttachmentsTool` (`updateUnpublishedPost`, with the same validation). Logic and tests:
  `overlay/libraries/nestjs-libraries/src/posts/post.content.update*.ts`; tool:
  `overlay/libraries/nestjs-libraries/src/chat/tools/post.content.tool.ts`; registration and the
  service method: patch 0004.

- **Snapchat provider** (December 2026): posts to a Snapchat Public Profile through Snap's Public
  Profile API. Post types: **Story** (each photo or video of the post is a Snap on the public Story;
  the text of the post is its caption; optional link, link sticker text and position, caption
  position, and how long the Story stays up: 1, 2, 3 or 7 days), **Spotlight** (one video; the text
  is its description, hashtags included, 160 characters; optional link, locale, and whether it shows
  on the profile) and **Saved Story** (one Saved Story on the profile made of every photo and video
  of the post, in order, with a title of up to 45 characters). Media is encrypted (AES-256-CBC) and
  uploaded in 32 MB parts as Snap requires. Channel analytics read the profile's daily stats. Env:
  `SNAPCHAT_CLIENT_ID`, `SNAPCHAT_CLIENT_SECRET`; redirect URL
  `<FRONTEND_URL>/integrations/social/snapchat`. The API is allowlist-only: make the OAuth app in
  Snap Ads Manager → Business Details and ask Snap to approve its client id before connecting.
  Request bodies, encryption, checks and answers: `overlay/libraries/nestjs-libraries/src/integrations/social/snapchat.api*.ts`
  (tested); provider: `snapchat.provider.ts` beside it; settings: `snapchat.dto.ts` and
  `overlay/apps/frontend/src/components/new-launch/providers/snapchat/`; channel icon:
  `overlay/apps/frontend/public/icons/platforms/snapchat.png` (a plain placeholder tile, swap in
  Snap's official icon from its brand page if wanted); registration: patch 0005.

- **TikTok (browser) channel** (December 2026): `tiktok-browser`, beside upstream's `tiktok`
  channels, which stay as they are. It does not use TikTok's API: it calls a separate private
  service that publishes the video. Exactly one MP4, always public (no audience setting); switches
  for comments, the AI label and "your brand". No comments on posts, no analytics. Env:
  `TIKTOK_POSTER_URL`, `TIKTOK_POSTER_TOKEN`, and optionally `TIKTOK_LOGIN_URL` (shown when TikTok
  wants a login). Connecting has no form. Postiz checks the login once a day and marks the channel
  when it is gone. The token stays in the environment; the channel's stored token is a fixed word.
  A post id is published once, so a repeating post, or a published post scheduled again, fails
  with a message that says to duplicate it, and keeps the link. Once Postiz has started sending a
  post (it can wait up to 5 minutes for the service), an edit saved with "Just update the post
  details" does not reach TikTok any more. Calls and their meaning:
  `overlay/libraries/nestjs-libraries/src/integrations/social/tiktok-browser.api*.ts` (tested);
  provider: `tiktok-browser.provider.ts` beside it; settings: `tiktok.browser.dto.ts` and
  `overlay/apps/frontend/src/components/new-launch/providers/tiktok-browser/`; icon: upstream's
  `tiktok.png`, copied by the build; registration and the caption hook: patch 0006.

The base commit is past upstream's X OAuth 2.0 fix (`fe070b0`), which no release had yet.

## Run

Actions → build → Run workflow → full upstream commit SHA. Production picks the image up only
through `comborivals/infra` (`.railway/railway.ts`, pull request + railway-apply).

When moving to a newer upstream commit, check that the patches still apply (the build fails if
not) and that upstream has not added its own equivalent.

## License

Postiz is licensed under AGPL-3.0. This repository is public and holds every change made to it,
which is the source offered for the modified version running at social.comborival.com.
