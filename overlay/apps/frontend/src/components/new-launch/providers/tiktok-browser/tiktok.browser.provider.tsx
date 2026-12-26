'use client';

// TikTok (browser) settings (Combo Rival, comborivals/postiz-build).
import { FC } from 'react';
import {
  PostComment,
  withProvider,
} from '@gitroom/frontend/components/new-launch/providers/high.order.provider';
import { TiktokBrowserDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/tiktok.browser.dto';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { Checkbox } from '@gitroom/react/form/checkbox';

const TiktokBrowserSettings: FC = () => {
  const { register } = useSettings();

  return (
    <div className="flex flex-col gap-[18px]">
      <div className="text-[14px]">
        One MP4 video, always public. Write hashtags with a space before and after.
      </div>
      <Checkbox
        label="Allow comments"
        {...register('allow_comments', { value: true })}
      />
      <Checkbox
        label="AI-generated content label"
        {...register('ai_label', { value: false })}
      />
      <Checkbox
        label="Promotes your own brand"
        {...register('your_brand', { value: false })}
      />
    </div>
  );
};

export default withProvider({
  postComment: PostComment.POST,
  comments: false,
  minimumCharacters: [],
  SettingsComponent: TiktokBrowserSettings,
  CustomPreviewComponent: undefined,
  dto: TiktokBrowserDto,
  maximumCharacters: 4000,
});
