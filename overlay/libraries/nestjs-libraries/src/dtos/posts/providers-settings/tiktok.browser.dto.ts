// TikTok (browser) settings (Combo Rival, comborivals/postiz-build).
import { IsBoolean, IsOptional } from 'class-validator';
import { JSONSchema } from 'class-validator-jsonschema';

export class TiktokBrowserDto {
  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Let viewers comment (default true). About this channel: every post is public, there is no audience setting; it takes exactly one MP4 video; write each hashtag in the text of the post with a space before and after.',
  })
  allow_comments?: boolean;

  @IsOptional()
  @IsBoolean()
  @JSONSchema({ description: 'Label the video as AI-generated (default false)' })
  ai_label?: boolean;

  @IsOptional()
  @IsBoolean()
  @JSONSchema({ description: 'Disclose the video as promoting your own brand (default false)' })
  your_brand?: boolean;
}
