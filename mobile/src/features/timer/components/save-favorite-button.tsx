import type { TimerSelection } from '../timer-logic';
import * as Haptics from 'expo-haptics';
import { Star } from 'lucide-react-native';
import * as React from 'react';
import { Pressable } from 'react-native';
import { useUniwind } from 'uniwind';
import { colors, Text } from '~/components/ui';
import { favoriteFromTimer, hasMatchingFavorite } from '~/features/timer-templates/template-logic';
import { useFavoriteTemplates } from '~/features/timer-templates/use-favorite-templates';
import { errorMessage, trpc } from '~/lib/api';
import { translate } from '~/lib/i18n';
import { showMessage } from '~/lib/notify';

/**
 * "Gem som favorit" på den kørende timer: kunde, projekt og beskrivelse
 * bliver en skabelon, der starter med ét tryk næste gang (web's
 * timerskabeloner). Skjult, når valget allerede er en favorit, eller når
 * timeren hverken har kunde eller projekt.
 */
export function SaveFavoriteButton({ selection }: { selection: TimerSelection }) {
  const { favorites, isLoaded } = useFavoriteTemplates();
  const utils = trpc.useUtils();
  const create = trpc.timerTemplates.create.useMutation();
  const { theme } = useUniwind();
  const tint = theme === 'dark' ? colors.neutral[300] : colors.neutral[600];

  const input = favoriteFromTimer(selection);
  if (!input || !isLoaded || hasMatchingFavorite(favorites, selection))
    return null;

  const save = async () => {
    try {
      await create.mutateAsync(input);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      await utils.timerTemplates.invalidate();
      showMessage({ message: translate('timer.favorite_saved', { name: input.name }), type: 'success' });
    }
    catch (error) {
      showMessage({ message: errorMessage(error), type: 'danger' });
    }
  };

  return (
    <Pressable
      onPress={() => void save()}
      disabled={create.isPending}
      accessibilityRole="button"
      accessibilityLabel={translate('timer.save_favorite')}
      className="mt-2 min-h-11 flex-row items-center gap-1.5 self-start rounded-full p-2 active:opacity-70 disabled:opacity-50"
      testID="timer-save-favorite"
    >
      <Star size={14} color={tint} />
      <Text className="text-sm font-medium text-neutral-600 dark:text-neutral-300">{translate('timer.save_favorite')}</Text>
    </Pressable>
  );
}
