import { Platform } from 'react-native';

/**
 * Skærme, der glider op nedefra ("Ny registrering", "Nyt klippekort").
 *
 * iOS viser `presentation: 'modal'` i sit eget lag oven på hele appen. Vores
 * bundark (`Modal`, `Select`) og toasts ligger i appens rod og kom derfor frem
 * BAG skærmen: man kunne ikke vælge kunde eller projekt og så ingen fejl. Et
 * almindeligt kort med samme bevægelse ligger under dem, som på Android.
 */
export function modalScreen(os: string = Platform.OS) {
  return os === 'ios'
    ? { presentation: 'card', animation: 'slide_from_bottom' } as const
    : { presentation: 'modal' } as const;
}
