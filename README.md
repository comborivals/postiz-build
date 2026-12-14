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

The base commit is past upstream's X OAuth 2.0 fix (`fe070b0`), which no release had yet.

## Run

Actions → build → Run workflow → full upstream commit SHA. Production picks the image up only
through `comborivals/infra` (`.railway/railway.ts`, pull request + railway-apply).

When moving to a newer upstream commit, check that the patches still apply (the build fails if
not) and that upstream has not added its own equivalent.

## License

Postiz is licensed under AGPL-3.0. This repository is public and holds every change made to it,
which is the source offered for the modified version running at social.comborival.com.
