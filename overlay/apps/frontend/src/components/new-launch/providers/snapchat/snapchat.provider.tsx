'use client';

import { FC } from 'react';
import {
  PostComment,
  withProvider,
} from '@gitroom/frontend/components/new-launch/providers/high.order.provider';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { SnapchatDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/snapchat.dto';
import { Select } from '@gitroom/react/form/select';
import { Input } from '@gitroom/react/form/input';
import { Checkbox } from '@gitroom/react/form/checkbox';
import { useT } from '@gitroom/react/translation/get.transation.service.client';

// Snapchat Public Profile posting (comborivals/postiz-build)
const SnapchatSettings: FC = () => {
  const { register, watch } = useSettings();
  const t = useT();
  const type = watch('type') || 'story';

  const help: Record<string, string> = {
    story: t(
      'snapchat_story_help',
      'Every photo or video becomes a snap of the profile\'s public Story, in order. Videos .mp4, 5-60 seconds. Snapchat takes no caption for Stories: the post text is not used.'
    ),
    spotlight: t(
      'snapchat_spotlight_help',
      'One .mp4 video, 6-60 seconds, at least 540x960. The post text is the Spotlight description (up to 160 characters, hashtags allowed). Snap reviews Spotlights before they go live.'
    ),
    saved_story: t(
      'snapchat_saved_story_help',
      'A new Saved Story on the profile, made of the photos and videos in order (5 minutes in all). The post text is not used.'
    ),
  };

  return (
    <div className="flex flex-col">
      <Select
        label={t('snapchat_post_type', 'Post as')}
        {...register('type', { value: 'story' })}
      >
        <option value="story">{t('snapchat_type_story', 'Story')}</option>
        <option value="spotlight">
          {t('snapchat_type_spotlight', 'Spotlight')}
        </option>
        <option value="saved_story">
          {t('snapchat_type_saved_story', 'Saved Story')}
        </option>
      </Select>
      <div className="text-[14px] mb-[18px] text-balance">{help[type]}</div>

      {type === 'saved_story' && (
        <Input
          label={t('snapchat_saved_story_title', 'Saved Story title')}
          maxLength={45}
          {...register('title')}
        />
      )}

      {type === 'spotlight' && (
        <>
          <Input
            label={t('snapchat_locale', 'Locale (language_COUNTRY)')}
            placeholder="en_US"
            {...register('locale', { value: 'en_US' })}
          />
          <div className="mb-[18px]">
            <Checkbox
              label={t(
                'snapchat_skip_save_to_profile',
                'Do not show this Spotlight on the profile'
              )}
              {...register('skip_save_to_profile')}
            />
          </div>
        </>
      )}
    </div>
  );
};

export default withProvider({
  postComment: PostComment.POST,
  minimumCharacters: [],
  comments: false,
  SettingsComponent: SnapchatSettings,
  CustomPreviewComponent: undefined,
  dto: SnapchatDto,
  maximumCharacters: 160,
});
