import { z } from 'zod';

/**
 * Contrats d'authentification partagés par l'API (validation des routes) et le Desktop
 * (formulaires, IPC). Documentation : docs/API.md.
 */

export const PASSWORD_MIN_LENGTH = 12;
/** Borne haute : Argon2 sur des entrées géantes serait un vecteur de déni de service. */
export const PASSWORD_MAX_LENGTH = 128;

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Adresse e-mail invalide' }).max(254));

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9._-]{1,30})[a-z0-9]$/, {
    message: "3 à 32 caractères : lettres, chiffres, '.', '_' ou '-' (ni au début ni à la fin)",
  });

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, { message: `${PASSWORD_MIN_LENGTH} caractères minimum` })
  .max(PASSWORD_MAX_LENGTH, { message: `${PASSWORD_MAX_LENGTH} caractères maximum` });

export const fullNameSchema = z.string().trim().min(1, { message: 'Nom requis' }).max(100);

/** Informations d'appareil transmises à la connexion (aucun identifiant matériel). */
export const deviceInfoSchema = z.object({
  installationId: z.uuid(),
  name: z.string().trim().min(1).max(64),
  platform: z.string().trim().min(1).max(16),
  osVersion: z.string().trim().min(1).max(64),
  appVersion: z.string().trim().min(1).max(32),
});
export type DeviceInfo = z.infer<typeof deviceInfoSchema>;

export const registerSchema = z.object({
  email: emailSchema,
  username: usernameSchema,
  fullName: fullNameSchema,
  password: passwordSchema,
});
export type RegisterInput = z.input<typeof registerSchema>;

export const loginSchema = z.object({
  /** Adresse e-mail ou nom d'utilisateur. */
  identifier: z.string().trim().toLowerCase().min(1).max(254),
  password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
  device: deviceInfoSchema,
});
export type LoginInput = z.input<typeof loginSchema>;

export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });
export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({
  token: z.string().trim().min(20).max(200),
  password: passwordSchema,
});
/** Changement depuis le profil : l'ancien mot de passe est exigé. */
export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, { message: 'Mot de passe actuel requis' }).max(PASSWORD_MAX_LENGTH),
    newPassword: passwordSchema,
  })
  .refine((v) => v.currentPassword !== v.newPassword, {
    message: 'Le nouveau mot de passe doit être différent de l’actuel',
    path: ['newPassword'],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export const verifyEmailSchema = z.object({ token: z.string().trim().min(20).max(200) });

export const publicUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  username: z.string(),
  fullName: z.string(),
  /** Photo de profil (identifiant stable : change à chaque nouvelle photo), ou null. */
  avatarId: z.uuid().nullable(),
  emailVerified: z.boolean(),
  createdAt: z.string(),
});
export type PublicUser = z.infer<typeof publicUserSchema>;

/** Réponse de /auth/login et /auth/refresh. */
export const authTokensSchema = z.object({
  accessToken: z.string(),
  /** Durée de validité de l'access token, en secondes. */
  accessTokenExpiresIn: z.number().int().positive(),
  refreshToken: z.string(),
  sessionId: z.uuid(),
});
export type AuthTokens = z.infer<typeof authTokensSchema>;

export const loginResponseSchema = authTokensSchema.extend({
  user: publicUserSchema,
  deviceId: z.uuid(),
});
export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const sessionSummarySchema = z.object({
  id: z.uuid(),
  current: z.boolean(),
  createdAt: z.string(),
  lastUsedAt: z.string(),
  expiresAt: z.string(),
  ip: z.string().nullable(),
  device: z
    .object({ id: z.uuid(), name: z.string(), platform: z.string(), appVersion: z.string() })
    .nullable(),
});
export type SessionSummary = z.infer<typeof sessionSummarySchema>;
