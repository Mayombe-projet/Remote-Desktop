import type { IpcError } from '@bureau/shared';
import type { z } from 'zod';

export type FieldErrors = Record<string, string>;

/** Erreurs de validation zod côté client → message par champ (premier message retenu). */
export function zodFieldErrors(error: z.ZodError): FieldErrors {
  const out: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.');
    out[key] ??= issue.message;
  }
  return out;
}

/** Erreur renvoyée par l'API → messages par champ + message général. */
export function apiErrors(error: IpcError): { fields: FieldErrors; message: string } {
  const fields: FieldErrors = {};
  for (const d of error.details ?? []) fields[d.path] ??= d.message;
  return { fields, message: error.message };
}
