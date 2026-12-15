import { z } from 'zod';
import { PASSWORD_MAX_LENGTH, loginResponseSchema } from './schemas.js';

/** Moyens de second facteur. `recovery` : code de secours à usage unique. */
export const mfaMethodSchema = z.enum(['totp', 'email', 'recovery']);
export type MfaMethod = z.infer<typeof mfaMethodSchema>;

/** Code à 6 chiffres (TOTP ou e-mail) ; les espaces saisis sont ignorés. */
export const otpCodeSchema = z
  .string()
  .transform((v) => v.replace(/\s+/g, ''))
  .pipe(z.string().regex(/^\d{6}$/, { message: 'Code à 6 chiffres attendu' }));

/** Code de secours : 10 caractères, tirets et casse ignorés. */
export const recoveryCodeSchema = z
  .string()
  .transform((v) => v.replace(/[\s-]+/g, '').toLowerCase())
  .pipe(z.string().regex(/^[a-z0-9]{10}$/, { message: 'Code de secours invalide' }));

/** Mot de passe actuel, exigé pour toute modification de la double authentification. */
export const mfaPasswordSchema = z.object({ password: z.string().min(1).max(PASSWORD_MAX_LENGTH) });

/** Connexion interrompue : le mot de passe est bon, un second facteur est attendu. */
export const mfaChallengeSchema = z.object({
  challengeId: z.uuid(),
  /** Moyens disponibles (hors codes de secours, toujours acceptés). */
  methods: z.array(z.enum(['totp', 'email'])).min(1),
  /** Adresse masquée (« a•••e@exemple.fr ») pour indiquer où part le code. */
  emailHint: z.string(),
  /** Un code e-mail vient d'être envoyé automatiquement (e-mail seul moyen disponible). */
  emailSent: z.boolean(),
});
export type MfaChallenge = z.infer<typeof mfaChallengeSchema>;

export const loginStepResponseSchema = z.union([
  loginResponseSchema,
  z.object({ mfaRequired: z.literal(true), challenge: mfaChallengeSchema }),
]);
export type LoginStepResponse = z.infer<typeof loginStepResponseSchema>;

export const mfaVerifySchema = z.object({
  challengeId: z.uuid(),
  method: mfaMethodSchema,
  code: z.string().min(1).max(32),
});
export type MfaVerifyInput = z.input<typeof mfaVerifySchema>;

export const mfaChallengeRefSchema = z.object({ challengeId: z.uuid() });

export const mfaStatusSchema = z.object({
  totp: z.boolean(),
  email: z.boolean(),
  /** Codes de secours encore utilisables. */
  recoveryCodesLeft: z.number().int().min(0),
});
export type MfaStatus = z.infer<typeof mfaStatusSchema>;

export const totpSetupSchema = z.object({
  /** Secret en base 32, pour une saisie manuelle dans l'application d'authentification. */
  secret: z.string(),
  /** URI otpauth:// à encoder en QR code. */
  otpauthUrl: z.string(),
});
export type TotpSetup = z.infer<typeof totpSetupSchema>;

export const mfaCodeSchema = z.object({ code: otpCodeSchema });

/** Réponse à une activation : les codes de secours ne sont montrés qu'une fois (null s'ils existaient déjà). */
export const mfaEnableResultSchema = z.object({
  status: mfaStatusSchema,
  recoveryCodes: z.array(z.string()).nullable(),
});
export type MfaEnableResult = z.infer<typeof mfaEnableResultSchema>;
