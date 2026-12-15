import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Stockage d'un secret unique (le refresh token). */
export interface SecretStore {
  load(): string | null;
  save(secret: string): void;
  clear(): void;
}

export interface Encryptor {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Secret chiffré par le système d'exploitation (Electron `safeStorage` : DPAPI sous Windows,
 * Keychain sous macOS, libsecret sous Linux). Si le chiffrement n'est pas disponible, rien n'est
 * écrit sur disque : la session n'est alors pas mémorisée entre deux lancements (jamais de clair).
 */
export class EncryptedFileStore implements SecretStore {
  constructor(
    private readonly file: string,
    private readonly crypto: Encryptor,
  ) {}

  load(): string | null {
    if (!this.crypto.isEncryptionAvailable() || !existsSync(this.file)) return null;
    try {
      return this.crypto.decryptString(readFileSync(this.file));
    } catch {
      this.clear();
      return null;
    }
  }

  save(secret: string): void {
    if (!this.crypto.isEncryptionAvailable()) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, this.crypto.encryptString(secret), { mode: 0o600 });
  }

  clear(): void {
    rmSync(this.file, { force: true });
  }
}
