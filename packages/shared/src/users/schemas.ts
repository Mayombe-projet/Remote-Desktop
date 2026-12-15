import { z } from 'zod';
import { fullNameSchema, publicUserSchema } from '../auth/schemas.js';

/**
 * Contrats du module Utilisateurs & Appareils (phase 4.2). Documentation : docs/API.md.
 */

/** Statut choisi par l'utilisateur. INVISIBLE : apparaît hors ligne pour les autres. */
export const presenceStatusSchema = z.enum(['AVAILABLE', 'BUSY', 'AWAY', 'INVISIBLE']);
export type PresenceStatus = z.infer<typeof presenceStatusSchema>;

export const localeSchema = z.enum(['fr', 'en']);

const statusMessageSchema = z
  .string()
  .trim()
  .max(140, { message: '140 caractères maximum' })
  .transform((s) => (s.length === 0 ? null : s));

/** Profil complet de l'utilisateur connecté. */
export const myProfileSchema = publicUserSchema.extend({
  statusMessage: z.string().nullable(),
  presenceStatus: presenceStatusSchema,
  locale: localeSchema,
});
export type MyProfile = z.infer<typeof myProfileSchema>;

export const updateProfileSchema = z
  .object({
    fullName: fullNameSchema.optional(),
    statusMessage: statusMessageSchema.nullable().optional(),
    presenceStatus: presenceStatusSchema.optional(),
    locale: localeSchema.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), {
    message: 'Aucune modification fournie',
  });
export type UpdateProfileInput = z.input<typeof updateProfileSchema>;

/** Présence telle que vue par un autre utilisateur ; `null` si elle ne lui est pas visible. */
export const presenceViewSchema = z
  .object({
    online: z.boolean(),
    /** Statut affiché (jamais INVISIBLE : un utilisateur invisible apparaît hors ligne). */
    status: z.enum(['AVAILABLE', 'BUSY', 'AWAY']).nullable(),
    lastSeenAt: z.string().nullable(),
  })
  .nullable();
export type PresenceView = z.infer<typeof presenceViewSchema>;

/** Fiche publique d'un autre utilisateur. Ne contient jamais l'adresse e-mail. */
export const userSummarySchema = z.object({
  id: z.uuid(),
  username: z.string(),
  fullName: z.string(),
  statusMessage: z.string().nullable(),
  presence: presenceViewSchema,
});
export type UserSummary = z.infer<typeof userSummarySchema>;

export const userSearchSchema = z.object({
  q: z.string().trim().min(2, { message: '2 caractères minimum' }).max(64),
});

// ───────────────────────────── Appareils ─────────────────────────────

export const deviceSummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  platform: z.string(),
  osVersion: z.string(),
  appVersion: z.string(),
  remoteControlEnabled: z.boolean(),
  /** Au moins une connexion temps réel active depuis cet appareil. */
  online: z.boolean(),
  /** Appareil de la session qui fait la requête. */
  current: z.boolean(),
  lastSeenAt: z.string().nullable(),
  createdAt: z.string(),
});
export type DeviceSummary = z.infer<typeof deviceSummarySchema>;

export const deviceUpdateSchema = z
  .object({
    name: z.string().trim().min(1, { message: 'Nom requis' }).max(64).optional(),
    remoteControlEnabled: z.boolean().optional(),
  })
  .refine((v) => v.name !== undefined || v.remoteControlEnabled !== undefined, {
    message: 'Aucune modification fournie',
  });
export type DeviceUpdateInput = z.input<typeof deviceUpdateSchema>;

// ─────────────────────── Événements temps réel ───────────────────────

export const userOnlineEventSchema = z.object({
  userId: z.uuid(),
  status: z.enum(['AVAILABLE', 'BUSY', 'AWAY']),
});
export const userOfflineEventSchema = z.object({ userId: z.uuid(), lastSeenAt: z.string() });
export const deviceOnlineEventSchema = z.object({ deviceId: z.uuid() });
export const deviceOfflineEventSchema = z.object({ deviceId: z.uuid(), lastSeenAt: z.string() });
export const deviceChangedEventSchema = z.object({ deviceId: z.uuid() });
