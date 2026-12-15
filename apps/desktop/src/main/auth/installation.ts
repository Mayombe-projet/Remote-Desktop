import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';

const fileSchema = z.object({ installationId: z.uuid() });

/**
 * Identifiant d'installation : UUID aléatoire créé au premier lancement.
 * Ce n'est pas un identifiant matériel et il n'authentifie rien à lui seul.
 */
export function getInstallationId(file: string): string {
  if (existsSync(file)) {
    const parsed = fileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8') || '{}'));
    if (parsed.success) return parsed.data.installationId;
  }
  const installationId = randomUUID();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ installationId }));
  return installationId;
}
