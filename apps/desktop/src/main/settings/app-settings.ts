import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { type AppSettings, type AppSettingsPatch, appSettingsSchema, mergeSettings } from '@bureau/shared';

/**
 * Préférences de l'application dans `settings.json`, au dossier de données de l'utilisateur : ce dossier
 * est conservé par les mises à jour et les redémarrages. Écriture atomique (fichier temporaire puis
 * renommage) pour qu'un arrêt brutal ne laisse jamais un fichier tronqué.
 */
export class AppSettingsStore {
  private value: AppSettings;
  private readonly listeners = new Set<(s: AppSettings) => void>();

  constructor(private readonly file: string) {
    this.value = this.read();
  }

  get(): AppSettings {
    return this.value;
  }

  onChange(listener: (s: AppSettings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  update(patch: AppSettingsPatch): AppSettings {
    const next = appSettingsSchema.safeParse(mergeSettings(this.value, patch));
    if (!next.success) return this.value;
    return this.commit(next.data);
  }

  reset(): AppSettings {
    // Les conversations en sourdine ne sont pas des préférences d'affichage : elles sont conservées.
    const fresh = appSettingsSchema.parse({});
    fresh.notifications.mutedConversations = this.value.notifications.mutedConversations;
    return this.commit(fresh);
  }

  mute(conversationId: string, muted: boolean): AppSettings {
    const others = this.value.notifications.mutedConversations.filter((id) => id !== conversationId);
    const mutedConversations = muted ? [...others, conversationId] : others;
    return this.commit({ ...this.value, notifications: { ...this.value.notifications, mutedConversations } });
  }

  private commit(value: AppSettings): AppSettings {
    this.value = value;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(value, null, 2));
      renameSync(tmp, this.file);
    } catch {
      // Non enregistré sur disque : la préférence reste valable jusqu'à la fermeture.
    }
    for (const l of this.listeners) l(value);
    return value;
  }

  private read(): AppSettings {
    try {
      const parsed = appSettingsSchema.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      if (parsed.success) return parsed.data;
    } catch {
      // Absent ou illisible : valeurs par défaut.
    }
    return appSettingsSchema.parse({});
  }
}
