'use client';

import { withContinueProvider } from '../with-continue-provider';

// Snapchat: pick the Public Profile this login connects (comborivals/postiz-build)
interface SnapchatProfileItem {
  id: string;
  name: string;
  username?: string;
  followers?: number;
  picture?: {
    data: {
      url: string;
    };
  };
}

interface SnapchatProfileSelection {
  id: string;
}

export const SnapchatContinue = withContinueProvider<
  SnapchatProfileItem,
  SnapchatProfileSelection
>({
  endpoint: 'pages',
  swrKey: 'load-snapchat-profiles',
  titleKey: 'select_snapchat_profile',
  titleDefault: 'Select Snapchat Public Profile:',
  emptyStateMessages: [
    {
      key: 'snapchat_no_profiles_found',
      text: "We couldn't find any Snapchat public profile this account can manage.",
    },
    {
      key: 'snapchat_ensure_profile_access',
      text: 'The account needs a role on the public profile (in Snap Business Manager), and the app must be allowlisted by Snap for the Public Profile API.',
    },
    {
      key: 'snapchat_try_again',
      text: 'Please close this dialog, delete the integration and try again.',
    },
  ],
  getItemId: (item) => item.id,
  getSelectionValue: (item) => ({ id: item.id }),
  transformSaveData: (selection) => selection,
  isSelected: (item, selection) => selection?.id === item.id,
  renderItem: (item) => (
    <>
      <div className="flex justify-center">
        {item.picture?.data?.url ? (
          <img
            className="w-[80px] h-[80px] object-cover rounded-full"
            src={item.picture.data.url}
            alt={item.name}
          />
        ) : (
          <div className="w-[80px] h-[80px] bg-input rounded-full flex items-center justify-center text-[32px] font-semibold">
            {item.name?.[0]?.toUpperCase() || '?'}
          </div>
        )}
      </div>
      <div className="text-sm font-medium">{item.name}</div>
      {item.username && (
        <div className="text-xs text-gray-500 break-all">@{item.username}</div>
      )}
      {!!item.followers && (
        <div className="text-xs text-gray-400">
          {item.followers.toLocaleString()} subscribers
        </div>
      )}
    </>
  ),
});
