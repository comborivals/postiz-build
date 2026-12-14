// PUT /media-widget/direct/:ticket (comborivals/postiz-build overlay): the raw
// file bytes as the request body, redeemed with a one-time ticket from
// createUploadTicketTool. No cookie and no API key: the ticket is the only
// credential (see upload.ticket.ts). Under /media-widget so it shares the
// upload widget's Cloudflare Access bypass; not part of MediaWidgetController,
// whose middleware checks the widget's own tickets.
import { Controller, Param, Put, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { UploadTicketError } from '@gitroom/nestjs-libraries/upload/upload.ticket';
import { getUploadTickets } from '@gitroom/nestjs-libraries/upload/upload.ticket.instance';

@ApiTags('Media')
@Controller('/media-widget/direct')
export class MediaDirectUploadController {
  private _storage = UploadFactory.createStorage();

  constructor(private _mediaService: MediaService) {}

  @Put('/:ticket')
  async upload(
    @Param('ticket') ticket: string,
    @Req() req: Request,
    @Res() res: Response
  ) {
    const header = req.headers['content-length'];
    const declaredLength = header === undefined ? undefined : Number(header);
    try {
      const result = await getUploadTickets().receive(
        ticket,
        req,
        declaredLength,
        async ({ stream, mime, ext, filename, org }) => {
          const uploaded = await this._storage.uploadStream(stream, mime, ext);
          const media = await this._mediaService.saveFile(
            org,
            uploaded.originalname,
            uploaded.path,
            filename
          );
          return this._mediaService.toUploadStatus(media as any);
        }
      );
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof UploadTicketError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      console.error('Direct upload failed', err);
      res.status(500).json({ error: 'Upload failed; ask for a new ticket and try again' });
    }
  }
}
