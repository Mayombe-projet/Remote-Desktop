import { z } from 'zod';

/**
 * Préférences de l'application, mémorisées sur l'ordinateur (dossier de données de l'utilisateur) :
 * elles survivent aux redémarrages et aux mises à jour. Chaque champ a une valeur par défaut, si bien
 * qu'un fichier d'une version antérieure reste lisible.
 */
export const appSettingsSchema = z.object({
  appearance: z
    .object({
      theme: z.enum(['system', 'light', 'dark']).default('system'),
      textSize: z.enum(['small', 'normal', 'large']).default('normal'),
      density: z.enum(['comfortable', 'compact']).default('comfortable'),
      reduceMotion: z.boolean().default(false),
    })
    .prefault({}),
  notifications: z
    .object({
      enabled: z.boolean().default(true),
      messages: z.boolean().default(true),
      calls: z.boolean().default(true),
      remote: z.boolean().default(true),
      /** Fichier partagé avec moi. */
      files: z.boolean().default(true),
      sound: z.boolean().default(true),
      /** Contenu du message dans la notification (sinon « Nouveau message »). */
      preview: z.boolean().default(true),
      /** Ne rien afficher entre deux heures (format HH:MM), sauf les appels si `allowCalls`. */
      quietHours: z
        .object({
          enabled: z.boolean().default(false),
          from: z
            .string()
            .regex(/^\d{2}:\d{2}$/)
            .default('22:00'),
          to: z
            .string()
            .regex(/^\d{2}:\d{2}$/)
            .default('07:00'),
          allowCalls: z.boolean().default(true),
        })
        .prefault({}),
      mutedConversations: z.array(z.uuid()).max(500).default([]),
    })
    .prefault({}),
  chat: z
    .object({
      /** Entrée envoie (sinon Ctrl+Entrée). */
      enterToSend: z.boolean().default(true),
      /** Prévenir les autres quand j'écris. */
      shareTyping: z.boolean().default(true),
      /** Regrouper les messages consécutifs d'une même personne. */
      groupMessages: z.boolean().default(true),
      /** Afficher l'heure de chaque message (sinon au survol). */
      showTimestamps: z.boolean().default(true),
      /** Brouillons non envoyés, par conversation. */
      keepDrafts: z.boolean().default(true),
    })
    .prefault({}),
  calls: z
    .object({
      joinMuted: z.boolean().default(false),
      joinCameraOff: z.boolean().default(false),
      microphoneId: z.string().max(256).nullable().default(null),
      cameraId: z.string().max(256).nullable().default(null),
      speakerId: z.string().max(256).nullable().default(null),
      noiseSuppression: z.boolean().default(true),
      echoCancellation: z.boolean().default(true),
      /** Sonnerie à l'arrivée d'un appel. */
      ringtone: z.boolean().default(true),
    })
    .prefault({}),
  system: z
    .object({
      launchAtLogin: z.boolean().default(false),
      /** Au démarrage avec Windows : rester dans la barre des tâches, fenêtre réduite. */
      startMinimized: z.boolean().default(false),
      /** Fermer la fenêtre la range dans la zone de notification : messages et appels arrivent toujours. */
      closeToTray: z.boolean().default(true),
    })
    .prefault({}),
});
export type AppSettings = z.infer<typeof appSettingsSchema>;
export type NotificationSettings = AppSettings['notifications'];

/** Modification partielle, section par section. */
export const appSettingsPatchSchema = z.object({
  appearance: appSettingsSchema.shape.appearance.unwrap().partial().optional(),
  notifications: appSettingsSchema.shape.notifications
    .unwrap()
    .omit({ mutedConversations: true })
    .extend({
      quietHours: appSettingsSchema.shape.notifications.unwrap().shape.quietHours.unwrap().partial(),
    })
    .partial()
    .optional(),
  chat: appSettingsSchema.shape.chat.unwrap().partial().optional(),
  calls: appSettingsSchema.shape.calls.unwrap().partial().optional(),
  system: appSettingsSchema.shape.system.unwrap().partial().optional(),
});
export type AppSettingsPatch = z.infer<typeof appSettingsPatchSchema>;

/** Applique une modification partielle (les heures calmes sont fusionnées champ par champ). */
export function mergeSettings(current: AppSettings, patch: AppSettingsPatch): AppSettings {
  const { quietHours, ...notifications } = patch.notifications ?? {};
  return {
    appearance: { ...current.appearance, ...patch.appearance },
    notifications: {
      ...current.notifications,
      ...notifications,
      quietHours: { ...current.notifications.quietHours, ...quietHours },
    },
    chat: { ...current.chat, ...patch.chat },
    calls: { ...current.calls, ...patch.calls },
    system: { ...current.system, ...patch.system },
  };
}

/** Vrai si l'heure locale `now` tombe dans la plage calme (qui peut passer minuit). */
export function inQuietHours(q: AppSettings['notifications']['quietHours'], now: Date): boolean {
  if (!q.enabled) return false;
  const minutes = (hhmm: string) => {
    const [h = 0, m = 0] = hhmm.split(':').map(Number);
    return h * 60 + m;
  };
  const t = now.getHours() * 60 + now.getMinutes();
  const from = minutes(q.from);
  const to = minutes(q.to);
  if (from === to) return false;
  return from < to ? t >= from && t < to : t >= from || t < to;
}
