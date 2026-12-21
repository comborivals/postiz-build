import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { JSONSchema } from 'class-validator-jsonschema';

// Snapchat Public Profile API posting (comborivals/postiz-build). The post
// text is only used as a Spotlight's description: Snap's Story and Saved Story
// endpoints take no caption.
export class SnapchatDto {
  @IsIn(['story', 'spotlight', 'saved_story'])
  @IsString()
  @JSONSchema({
    description:
      'Where to publish. "story": every photo/video becomes a snap of the public profile\'s Story, in order (no caption). ' +
      '"spotlight": exactly one .mp4 video (6-60s, at least 540x960) submitted to Spotlight, the post text is its description (up to 160 characters, hashtags allowed). ' +
      '"saved_story": a new Saved Story on the profile made of the photos/videos in order (5 minutes in all), titled with "title".',
  })
  type: 'story' | 'spotlight' | 'saved_story';

  @ValidateIf((o) => o.type === 'saved_story')
  @IsString()
  @MaxLength(45)
  @Matches(/\S/, { message: 'A Saved Story needs a title' })
  @JSONSchema({
    description: 'Saved Story title, required for type "saved_story". Up to 45 characters.',
  })
  title?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[a-z]{2,3}_[A-Z]{2}$/, {
    message: 'The locale must look like en_US',
  })
  @JSONSchema({
    description:
      'Spotlight only: the language and country of the Spotlight, like "en_US". Defaults to en_US.',
  })
  locale?: string;

  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Spotlight only: when true the Spotlight is not shown on the public profile. Defaults to false.',
  })
  skip_save_to_profile?: boolean;
}
