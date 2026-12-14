// createUploadTicketTool (comborivals/postiz-build overlay): a one-time URL to
// which a script without the API key PUTs one declared file.
import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { Injectable } from '@nestjs/common';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';
import {
  CHUNKED_UPLOAD_LIMITS,
  ChunkedUploadError,
  SUPPORTED_TYPES_TEXT,
} from '@gitroom/nestjs-libraries/upload/chunked.upload.store';
import { getUploadTickets } from '@gitroom/nestjs-libraries/upload/upload.ticket.instance';

const MB = (bytes: number) => `${bytes / 1024 / 1024} MB`;

@Injectable()
export class CreateUploadTicketTool implements AgentToolInterface {
  name = 'createUploadTicketTool';

  run() {
    return createTool({
      id: 'createUploadTicketTool',
      description: `Get a one-time URL to upload one file into the media library with a plain HTTP request, from a script that has the file but no API key.
Declare the file: { filename, mimeType, totalBytes, sha256 } -> { uploadUrl, expiresAt, maxBytes, method }.
Then send the raw file bytes as the whole request body:
  PUT <uploadUrl>
  Content-Type: application/octet-stream   (or the file's type; never application/json or a form type)
  Content-Length: <totalBytes>              (optional; if sent it must equal totalBytes)
  body: the file bytes, not base64, not multipart
  e.g. curl --fail -X PUT -H 'Content-Type: application/octet-stream' --data-binary @clip.mp4 '<uploadUrl>'
No other header and no API key. The answer is JSON { id, path, status }, the same media as uploadFromUrlTool returns (usable as a post attachment, listed by mediaListTool), or { error } with status 400 (size or sha256 differs), 404 (unknown ticket), 410 (ticket expired or already used), 413 or 415 (type or size not allowed).
The URL works once, for 15 minutes, for exactly the declared file: size, sha256 and type (checked from the bytes) must match. Any request spends it, even a refused one; ask for a new ticket to try again.
Accepted: ${SUPPORTED_TYPES_TEXT}. At most ${MB(CHUNKED_UPLOAD_LIMITS.maxFileBytes)} per file, ${MB(CHUNKED_UPLOAD_LIMITS.maxImageBytes)} per image. MOV is not accepted: convert to MP4 first.`,
      mcp: {
        annotations: {
          title: 'Create Upload Ticket',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      inputSchema: z.object({
        filename: z.string().describe('File name, e.g. clip.mp4 (kept as the media name)'),
        mimeType: z
          .string()
          .describe('image/png, image/jpeg, image/webp, image/gif or video/mp4'),
        totalBytes: z.number().int().describe('Exact size of the file in bytes'),
        sha256: z
          .string()
          .describe('Lower-case hex SHA-256 of the file (64 characters)'),
      }),
      outputSchema: z.object({
        uploadUrl: z.string().optional(),
        expiresAt: z.string().optional(),
        maxBytes: z.number().optional(),
        method: z.string().optional(),
        error: z.string().optional(),
      }),
      execute: async (inputData, context) => {
        try {
          checkAuth(inputData, context);
          const raw = (context?.requestContext as any)?.get('organization');
          const org = raw ? JSON.parse(raw as string) : null;
          const issued = await getUploadTickets().issue(org?.id, inputData as any);
          const base = (
            process.env.NEXT_PUBLIC_OVERRIDE_BACKEND_URL ||
            process.env.NEXT_PUBLIC_BACKEND_URL ||
            ''
          ).replace(/\/+$/, '');
          return {
            uploadUrl: `${base}/media-widget/direct/${issued.ticket}`,
            expiresAt: issued.expiresAt,
            maxBytes: issued.maxBytes,
            method: 'PUT',
          };
        } catch (err) {
          return {
            error:
              err instanceof ChunkedUploadError
                ? err.message
                : `Failed to create an upload ticket: ${err instanceof Error ? err.message : 'Unexpected error'}`,
          };
        }
      },
    });
  }
}
