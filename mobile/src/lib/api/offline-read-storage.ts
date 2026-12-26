import * as Crypto from 'expo-crypto';
import { encryptedStorage } from '~/lib/encrypted-storage';

const SNAPSHOT = 'snapshot';
const disk = encryptedStorage('offline-read-v1', 'offline-read-key-v1');

export const offlineReadDisk = {
  read: () => disk.open(false)?.getString(SNAPSHOT),
  write: (value: string) => {
    try {
      disk.open(true)?.set(SNAPSHOT, value);
    }
    catch {
      // En fuld disk må ikke få et gennemført serverkald til at fejle.
    }
  },
  remove: () => {
    try {
      disk.open(false)?.remove(SNAPSHOT);
    }
    catch {
      // Invalidér filens nøgle, hvis selve snapshotværdien ikke kunne fjernes.
      disk.invalidate();
    }
  },
};

export async function cookieProof(cookie: string) {
  // Session-data-cookien kan rotere ved almindelige reads. Session-tokenet
  // er identitetsbeviset. Kun fingeraftrykket gemmes i læsecachen.
  const tokens = cookie.split(';').map(part => part.trim()).filter(part => /^[\w.-]*session_token=.+$/.test(part));
  return tokens.length === 1 ? Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, tokens[0]!) : null;
}
