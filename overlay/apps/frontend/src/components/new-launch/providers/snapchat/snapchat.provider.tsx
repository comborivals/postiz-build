'use client';

// Snapchat Public Profile settings (Combo Rival, comborivals/postiz-build).
import { FC } from 'react';
import {
  PostComment,
  withProvider,
} from '@gitroom/frontend/components/new-launch/providers/high.order.provider';
import { SnapchatDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/snapchat.dto';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { Select } from '@gitroom/react/form/select';
import { Input } from '@gitroom/react/form/input';
import { Checkbox } from '@gitroom/react/form/checkbox';

const postTypes = [
  { value: 'story', label: 'Story (each photo or video is a Snap)' },
  { value: 'spotlight', label: 'Spotlight (one video)' },
  { value: 'saved_story', label: 'Saved Story on the profile' },
];

const ttls = [
  { value: 'ONE_DAY', label: '1 day' },
  { value: 'TWO_DAYS', label: '2 days' },
  { value: 'THREE_DAYS', label: '3 days' },
  { value: 'ONE_WEEK', label: '7 days' },
];

const SnapchatSettings: FC = () => {
  const { register, watch } = useSettings();
  const postType = watch('post_type') || 'story';
  const link = watch('link');

  return (
    <div className="flex flex-col gap-[18px]">
      <Select label="Post to" {...register('post_type', { value: 'story' })}>
        {postTypes.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </Select>

      {postType === 'story' && (
        <>
          <Select label="Story stays up for" {...register('story_ttl', { value: 'ONE_DAY' })}>
            {ttls.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
          <Input
            label="Caption position, 0 (top) to 1 (bottom), empty for Snap's default"
            type="number"
            step="0.05"
            min="0"
            max="1"
            {...register('caption_position', {
              setValueAs: (v: string) => (v === '' || v === undefined ? undefined : Number(v)),
            })}
          />
        </>
      )}

      {postType === 'spotlight' && (
        <>
          <Input
            label="Language of the description (like en_US or ar_AE)"
            {...register('locale', { value: 'en_US' })}
          />
          <Checkbox
            label="Show this Spotlight on the profile"
            {...register('shown_on_profile', { value: true })}
          />
        </>
      )}

      {postType === 'saved_story' && (
        <Input
          label="Saved Story title (45 characters, empty uses the text)"
          maxLength={45}
          {...register('saved_story_title')}
        />
      )}

      {postType !== 'saved_story' && (
        <>
          <Input label="Link (optional, full https address)" {...register('link')} />
          {!!link && (
            <>
              <Input
                label="Link sticker text (40 characters, no emoji)"
                maxLength={40}
                {...register('link_sticker_text')}
              />
              <div className="flex gap-[12px]">
                <Input
                  label="Sticker X (0-1)"
                  type="number"
                  step="0.05"
                  min="0"
                  max="1"
                  {...register('link_sticker_x', {
                    setValueAs: (v: string) => (v === '' || v === undefined ? undefined : Number(v)),
                  })}
                />
                <Input
                  label="Sticker Y (0-1)"
                  type="number"
                  step="0.05"
                  min="0"
                  max="1"
                  {...register('link_sticker_y', {
                    setValueAs: (v: string) => (v === '' || v === undefined ? undefined : Number(v)),
                  })}
                />
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
};

export default withProvider({
  postComment: PostComment.POST,
  comments: false,
  minimumCharacters: [],
  SettingsComponent: SnapchatSettings,
  CustomPreviewComponent: undefined,
  dto: SnapchatDto,
  // Story captions are 250 characters, Spotlight descriptions 160
  maximumCharacters: (settings: any) =>
    settings?.post_type === 'spotlight' ? 160 : 250,
});
