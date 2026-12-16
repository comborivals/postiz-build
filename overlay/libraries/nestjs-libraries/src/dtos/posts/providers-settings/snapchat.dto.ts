// Snapchat Public Profile settings (Combo Rival, comborivals/postiz-build).
import {
  IsBoolean,
  IsDefined,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { JSONSchema } from 'class-validator-jsonschema';

export class SnapchatDto {
  @IsIn(['story', 'spotlight', 'saved_story'])
  @IsDefined()
  @JSONSchema({
    description:
      'story: posts each photo or video to the public Story. spotlight: submits one video to Spotlight (the text is its description, hashtags included). saved_story: makes a Saved Story on the profile from all the media, in order.',
  })
  post_type: 'story' | 'spotlight' | 'saved_story';

  @IsIn(['ONE_DAY', 'TWO_DAYS', 'THREE_DAYS', 'ONE_WEEK'])
  @IsOptional()
  @JSONSchema({ description: 'Story only: how long the Story stays up (default one day)' })
  story_ttl?: 'ONE_DAY' | 'TWO_DAYS' | 'THREE_DAYS' | 'ONE_WEEK';

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  @JSONSchema({
    description:
      'Story only: where the caption sits, 0 (top) to 1 (bottom). The text of the post is the caption.',
  })
  caption_position?: number;

  @ValidateIf((o) => !!o.link)
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  @IsOptional()
  @JSONSchema({ description: 'Story and Spotlight: a link added to every Snap' })
  link?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  @JSONSchema({ description: 'Text on the link sticker, at most 40 characters, no emoji' })
  link_sticker_text?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  link_sticker_x?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  link_sticker_y?: number;

  @IsOptional()
  @IsString()
  @JSONSchema({ description: 'Spotlight only: language of the description, like en_US or ar_AE (default en_US)' })
  locale?: string;

  @IsOptional()
  @IsBoolean()
  @JSONSchema({ description: 'Spotlight only: false hides the Spotlight from the profile (default shown)' })
  shown_on_profile?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(45)
  @JSONSchema({ description: 'Saved Story only: its title, at most 45 characters (default the text of the post)' })
  saved_story_title?: string;
}
