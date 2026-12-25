import type { QueuedMutation } from './queue-logic';
import type { EnqueueOptions } from './queue-store';
import { onlineManager } from '@tanstack/react-query';
import { translate } from '~/lib/i18n';
import { showMessage } from '~/lib/notify';
import { offlineQueue } from './queue-store';

export function isOffline(): boolean {
  return !onlineManager.isOnline();
}

/** Læg mutationen i køen og fortæl brugeren at den synkroniseres senere. */
export function enqueueOffline(mutation: QueuedMutation, opts: EnqueueOptions = {}): void {
  offlineQueue().enqueue(mutation, undefined, opts);
  if (opts.rejectedWith) {
    showMessage({
      message: translate('offline.saved_login_title'),
      description: translate('offline.saved_login_body'),
      type: 'info',
    });
    return;
  }
  showMessage({
    message: translate('offline.saved_title'),
    description: translate('offline.saved_body'),
    type: 'info',
  });
}
