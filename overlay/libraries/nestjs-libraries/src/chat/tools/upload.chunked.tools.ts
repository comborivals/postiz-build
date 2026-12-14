// Chunked upload over MCP (comborivals/postiz-build overlay): uploadStartTool,
// uploadChunkTool, uploadFinishTool. For agents whose files live in their own
// sandbox, with no public URL, no browser widget and no route to a presigned
// URL. The parts are kept by ChunkedUploadStore; finish streams them into the
// same storage and media records the media library uses.
import { AgentToolInterface } from '@gitroom/nestjs-libraries/chat/agent.tool.interface';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { Injectable } from '@nestjs/common';
import { tmpdir } from 'os';
import { join } from 'path';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { checkAuth } from '@gitroom/nestjs-libraries/chat/auth.context';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import {
  CHUNKED_UPLOAD_LIMITS,
  ChunkedUploadError,
  ChunkedUploadStore,
  SUPPORTED_TYPES_TEXT,
} from '@gitroom/nestjs-libraries/upload/chunked.upload.store';

// One store for the backend process: the three tools share its uploads.
// Created on first use, so other processes that load this module (the
// orchestrator) never touch the folder the backend keeps parts in
let current: ChunkedUploadStore | undefined;
const getStore = () => {
  if (!current) {
    current = new ChunkedUploadStore(join(tmpdir(), 'postiz-chunked-uploads'));
    current.startSweeper();
  }
  return current;
};

const MB = (bytes: number) => `${bytes / 1024 / 1024} MB`;

const orgOf = (inputData: any, context: any): string => {
  checkAuth(inputData, context);
  const raw = (context?.requestContext as any)?.get('organization');
  const org = raw ? JSON.parse(raw as string) : null;
  if (!org?.id) {
    throw new ChunkedUploadError('Not authorized');
  }
  return org.id;
};

const failure = (prefix: string, err: unknown) => ({
  error:
    err instanceof ChunkedUploadError
      ? err.message
      : `${prefix}: ${err instanceof Error ? err.message : 'Unexpected error'}`,
});

const FLOW = `Chunked upload of a file you hold (no public URL needed), in three steps:
1. uploadStartTool({ filename, mimeType, totalBytes, sha256 }) -> { uploadId, maxChunkBytes }
2. uploadChunkTool({ uploadId, index, dataBase64 }) for index 0, 1, 2, ...: each chunk is the next slice of the file of at most ${MB(CHUNKED_UPLOAD_LIMITS.maxChunkBytes)} (${CHUNKED_UPLOAD_LIMITS.maxChunkBytes} bytes) of raw bytes, base64-encoded. Any order; re-sending an index replaces it.
3. uploadFinishTool({ uploadId, adjust? }) -> { id, path, status }, the same media as uploadFromUrlTool returns, usable as a post attachment and listed by mediaListTool.
Accepted: ${SUPPORTED_TYPES_TEXT} (checked from the bytes, not the name). At most ${MB(CHUNKED_UPLOAD_LIMITS.maxFileBytes)} per file, ${MB(CHUNKED_UPLOAD_LIMITS.maxImageBytes)} per image. An upload not finished within 30 minutes of start is discarded. MOV is not accepted: convert to MP4 first.`;

@Injectable()
export class UploadStartTool implements AgentToolInterface {
  name = 'uploadStartTool';

  run() {
    return createTool({
      id: 'uploadStartTool',
      description: `Start a chunked upload of a file into the media library. ${FLOW}`,
      mcp: {
        annotations: {
          title: 'Start Chunked Upload',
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
        totalBytes: z.number().int().describe('Exact size of the whole file in bytes'),
        sha256: z
          .string()
          .describe('Lower-case hex SHA-256 of the whole file (64 characters)'),
      }),
      outputSchema: z.object({
        uploadId: z.string().optional(),
        maxChunkBytes: z.number().optional(),
        expiresAt: z.string().optional(),
        error: z.string().optional(),
      }),
      execute: async (inputData, context) => {
        try {
          return await getStore().start(orgOf(inputData, context), inputData as any);
        } catch (err) {
          return failure('Failed to start the upload', err);
        }
      },
    });
  }
}

@Injectable()
export class UploadChunkTool implements AgentToolInterface {
  name = 'uploadChunkTool';

  run() {
    return createTool({
      id: 'uploadChunkTool',
      description: `Send one chunk of a chunked upload started with uploadStartTool. ${FLOW}`,
      mcp: {
        annotations: {
          title: 'Upload Chunk',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      inputSchema: z.object({
        uploadId: z.string().describe('The uploadId returned by uploadStartTool'),
        index: z
          .number()
          .int()
          .describe('Position of this chunk, counted from 0'),
        dataBase64: z
          .string()
          .describe(
            `The chunk's raw bytes (at most ${CHUNKED_UPLOAD_LIMITS.maxChunkBytes}), standard base64`
          ),
      }),
      outputSchema: z.object({
        index: z.number().optional(),
        received: z
          .number()
          .optional()
          .describe('Bytes received so far for this upload'),
        totalBytes: z.number().optional(),
        error: z.string().optional(),
      }),
      execute: async (inputData, context) => {
        try {
          return await getStore().chunk(
            orgOf(inputData, context),
            inputData.uploadId,
            inputData.index,
            inputData.dataBase64
          );
        } catch (err) {
          return failure('Failed to store the chunk', err);
        }
      },
    });
  }
}

@Injectable()
export class UploadFinishTool implements AgentToolInterface {
  private _storage = UploadFactory.createStorage();

  constructor(private _mediaService: MediaService) {}
  name = 'uploadFinishTool';

  run() {
    return createTool({
      id: 'uploadFinishTool',
      description: `Finish a chunked upload: checks that every chunk arrived, the size and the sha256, checks the type from the bytes, and saves the file to the media library. ${FLOW}
Set adjust to true (off by default) to adjust the media to the platforms' limits after the upload, exactly as uploadFromUrlTool does; the status is then "processing" until it is "ready" (check with mediaStatusTool and the returned id). On an error about a missing chunk, send it and call this again.`,
      mcp: {
        annotations: {
          title: 'Finish Chunked Upload',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      inputSchema: z.object({
        uploadId: z.string().describe('The uploadId returned by uploadStartTool'),
        adjust: z
          .boolean()
          .optional()
          .describe(
            "Adjust the media to the platforms' limits (resize and re-encode) after the upload. Defaults to false"
          ),
      }),
      outputSchema: z.object({
        id: z.string().optional(),
        path: z.string().optional(),
        status: z.string().optional(),
        warning: z.string().optional(),
        error: z.string().optional(),
      }),
      execute: async (inputData, context) => {
        try {
          const org = orgOf(inputData, context);
          return await getStore().finish(
            org,
            inputData.uploadId,
            async ({ stream, mime, ext, filename }) => {
              const uploaded = await this._storage.uploadStream(stream, mime, ext);
              const media = inputData.adjust
                ? await this._mediaService.saveUploadedFile(
                    org,
                    uploaded.originalname,
                    uploaded.path,
                    filename
                  )
                : await this._mediaService.saveFile(
                    org,
                    uploaded.originalname,
                    uploaded.path,
                    filename
                  );
              return this._mediaService.toUploadStatus(media as any);
            }
          );
        } catch (err) {
          return failure('Failed to finish the upload', err);
        }
      },
    });
  }
}
