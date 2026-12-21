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

- **Snapchat channel** (December 2026): provider `snapchat` on Snap's Public Profile API. One
  channel is one Public Profile, picked after login from the login's own profile and its
  organizations' profiles. Post types (setting `type`): **Story** (every photo/video becomes a snap
  of the public Story, in order; Snap takes no caption), **Spotlight** (one .mp4, 6-60s, the post
  text is the description, up to 160 characters; `locale`, `skip_save_to_profile`), **Saved Story**
  (a new titled Saved Story of the photos/videos in order; `title` up to 45 characters). Media is
  AES-256-CBC encrypted and uploaded in parts as Snap requires; creates use upstream's
  arm -> confirm -> publish handshake, so an interrupted create is reported, never repeated.
  Profile and Spotlight/Saved Story analytics. Needs `SNAPCHAT_CLIENT_ID` / `SNAPCHAT_CLIENT_SECRET`
  from an OAuth app made in Snap Business Manager (not the Snap Kit developer portal) and allowlisted
  by Snap for the Public Profile API, redirect URI `<FRONTEND_URL>/integrations/social/snapchat`.
  Provider: `overlay/libraries/nestjs-libraries/src/integrations/social/snapchat.provider.ts`;
  logic and tests: `.../integrations/social/snapchat/snapchat.logic*.ts`; settings:
  `.../dtos/posts/providers-settings/snapchat.dto.ts`; frontend: `overlay/apps/frontend/.../snapchat/`;
  registration: patch 0005. The platform icon is a placeholder.

The base commit is past upstream's X OAuth 2.0 fix (`fe070b0`), which no release had yet.

## Run

Actions → build → Run workflow → full upstream commit SHA. Production picks the image up only
through `comborivals/infra` (`.railway/railway.ts`, pull request + railway-apply).

When moving to a newer upstream commit, check that the patches still apply (the build fails if
not) and that upstream has not added its own equivalent.

## License

Postiz is licensed under AGPL-3.0. This repository is public and holds every change made to it,
which is the source offered for the modified version running at social.comborival.com.
