import type { PausedOnServer } from './timer-service';
import { Alert } from 'react-native';
import { formatHours } from '~/lib/format';
import { translate } from '~/lib/i18n';

export type PauseAnswer = 'save' | 'discard' | 'cancel';

/**
 * Serveren holder tid på pause, som ikke er gemt (sat på pause på web, eller af
 * serveren efter en glemt timer). En ny start ville kassere den, så brugeren
 * vælger selv. Uden et valg startes intet.
 */
export function askAboutPause(paused: PausedOnServer): Promise<PauseAnswer> {
  return new Promise((resolve) => {
    Alert.alert(
      translate('timer.paused_title', { hours: formatHours(paused.seconds / 3600) }),
      translate('timer.paused_body'),
      [
        { text: translate('timer.cancel'), style: 'cancel', onPress: () => resolve('cancel') },
        { text: translate('timer.paused_discard'), style: 'destructive', onPress: () => resolve('discard') },
        { text: translate('timer.paused_save'), onPress: () => resolve('save') },
      ],
      { cancelable: false },
    );
  });
}
