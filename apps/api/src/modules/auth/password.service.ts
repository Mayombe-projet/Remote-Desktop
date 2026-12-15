import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';

/**
 * Hachage Argon2id. Paramètres alignés sur la recommandation OWASP (m = 19 Mio, t = 2, p = 1),
 * relevés à 64 Mio / t = 3 : coût ≈ 50–100 ms par vérification sur un serveur courant.
 */
const OPTIONS = { type: argon2.argon2id, memoryCost: 65_536, timeCost: 3, parallelism: 1 } as const;

@Injectable()
export class PasswordService {
  /** Hash factice : permet un temps de réponse constant quand le compte n'existe pas. */
  private readonly dummyHash = argon2.hash('dummy-password-for-timing', OPTIONS);

  hash(password: string): Promise<string> {
    return argon2.hash(password, OPTIONS);
  }

  async verify(hash: string | null, password: string): Promise<boolean> {
    const target = hash ?? (await this.dummyHash);
    try {
      const ok = await argon2.verify(target, password);
      return hash !== null && ok;
    } catch {
      return false;
    }
  }

  needsRehash(hash: string): boolean {
    return argon2.needsRehash(hash, OPTIONS);
  }
}
