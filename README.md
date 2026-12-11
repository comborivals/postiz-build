# postiz-build

Builds [Postiz](https://github.com/gitroomhq/postiz-app) from a pinned upstream commit into
`ghcr.io/comborivals/postiz:<commit sha>`, the same way upstream builds its release images
(`Dockerfile.dev`), amd64 only. No Postiz code lives here.

Used only while a fix Combo Rival needs is on upstream `main` but not yet in a release
(December 2026: X OAuth 2.0, upstream commit `fe070b0`). Once upstream releases it,
production goes back to the official `ghcr.io/gitroomhq/postiz-app:<version>` image.

Run: Actions → build → Run workflow → full commit SHA. Production picks the image up
only through `comborivals/infra` (`.railway/railway.ts`, pull request + railway-apply).

Postiz is licensed under AGPL-3.0; this repository only builds it unmodified.
