import type * as ExpoSecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

function unavailable(): never {
  throw new Error('SecureStore unavailable');
}

// Reads behave like an empty store. Never pretend that a credential was saved.
const missing = {
  isAvailableAsync: async () => false,
  getItem: () => null,
  getItemAsync: async () => null,
  setItem: unavailable,
  setItemAsync: async () => unavailable(),
  deleteItemAsync: async () => unavailable(),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: undefined,
};

function loadSecureStore() {
  if (Platform.OS === 'web')
    return missing;
  try {
    // Expo resolves the native module at import time, before isAvailableAsync.
    return require('expo-secure-store') as typeof ExpoSecureStore;
  }
  catch (error) {
    if (error instanceof Error && error.message === 'Cannot find native module \'ExpoSecureStore\'')
      return missing;
    throw error;
  }
}

export const SecureStore = loadSecureStore();
