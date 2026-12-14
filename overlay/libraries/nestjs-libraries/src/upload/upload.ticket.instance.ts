// The process-wide UploadTickets, backed by Postiz's Redis (comborivals/postiz-build overlay).
// Redis is shared by every process, so a ticket issued over MCP is redeemed by
// whichever backend process gets the upload request, exactly once (GETDEL).
import { tmpdir } from 'os';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { UploadTickets } from '@gitroom/nestjs-libraries/upload/upload.ticket';

let current: UploadTickets | undefined;

export const getUploadTickets = () => {
  if (!current) {
    const redis = ioRedis as any;
    current = new UploadTickets(
      {
        set: (key, value, ttlSeconds) => redis.set(key, value, 'EX', ttlSeconds),
        getdel: (key) => redis.getdel(key),
        get: (key) => redis.get(key),
      },
      tmpdir()
    );
  }
  return current;
};
