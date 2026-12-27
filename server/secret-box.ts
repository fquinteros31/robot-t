import type { Credentials } from './security';

/** Server-private text encryption used for UID links, proposals and other sealed values. */
export interface TextCipher {
  encryptText(value: string): string;
  decryptText(value: string): string;
}

type VaultLike = {
  encryptText?: (value: string) => string;
  decryptText?: (value: string) => string;
  encrypt?: (value: Credentials) => string;
  decrypt?: (value: string) => Credentials;
};

/**
 * Prefers Vault's native AES-GCM text methods. The object fallback keeps the
 * lightweight JSON test vaults working without exposing ciphertext as plain text
 * through this module.
 */
export function textCipherFromVault(vault: VaultLike): TextCipher {
  if (typeof vault.encryptText === 'function' && typeof vault.decryptText === 'function') {
    return {
      encryptText: (value) => vault.encryptText!(value),
      decryptText: (value) => vault.decryptText!(value),
    };
  }
  const encrypt = vault.encrypt;
  const decrypt = vault.decrypt;
  if (!encrypt || !decrypt) throw new Error('El cifrado del servidor no está disponible');
  return {
    encryptText: (value) => encrypt({ environment: 'real', apiKey: value, apiSecret: '' }),
    decryptText: (value) => decrypt(value).apiKey,
  };
}
