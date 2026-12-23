import { Linking, Platform, Share } from 'react-native';
import { reviewUrls, storeUrl } from '~/features/more/links';
import { brand } from '~/features/server/server-config';
import { translate } from '~/lib/i18n';
import { showMessage } from '~/lib/notify';

/**
 * Åbner butikkens anmeldelsesside. Ikke `StoreReview.requestReview()`: iOS viser højst den dialog
 * tre gange om året og ellers ingenting, så en knap ville se død ud. Apple anbefaler linket til knapper.
 */
export async function rateApp(): Promise<void> {
  for (const url of reviewUrls(brand, Platform.OS)) {
    try {
      await Linking.openURL(url);
      return;
    }
    catch {
      // Butiksappen mangler: prøv næste adresse.
    }
  }
  showMessage({ message: translate('common.error_generic'), type: 'danger' });
}

/** Del-arket med butikslinket for den platform, brugeren sidder på. */
export async function shareApp(): Promise<void> {
  try {
    await Share.share({ message: translate('settings.about.share_message', { url: storeUrl(Platform.OS) }) });
  }
  catch {
    showMessage({ message: translate('common.error_generic'), type: 'danger' });
  }
}
