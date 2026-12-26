import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';
import { createMMKV } from 'react-native-mmkv';
import { SecureStore } from '~/lib/secure-store';

const KEY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * En krypteret MMKV-fil, hvis nøgle ligger i SecureStore. `open` svarer
 * `undefined`, når nøglelageret ikke kan bruges; kalderen må så nøjes med
 * hukommelsen.
 */
export function encryptedStorage(id: string, keyName: string) {
  let database: ReturnType<typeof createMMKV> | undefined;
  return {
    open: (create: boolean) => {
      if (database || Platform.OS === 'web')
        return database;
      try {
        let key = SecureStore.getItem(keyName);
        if (!key && create) {
          const bytes = Crypto.getRandomBytes(16);
          key = Array.from(bytes, byte => KEY_ALPHABET[byte % KEY_ALPHABET.length]).join('');
          SecureStore.setItem(keyName, key, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
        }
        if (key)
          database = createMMKV({ id, encryptionKey: key });
      }
      catch {
        // Uden adgang til enhedens nøglelager bruges kun hukommelsen.
      }
      return database;
    },
    /** Gør filen ulæselig, når en værdi ikke kunne fjernes. */
    invalidate: () => {
      database = undefined;
      void SecureStore.deleteItemAsync(keyName).catch(() => {});
    },
  };
}
