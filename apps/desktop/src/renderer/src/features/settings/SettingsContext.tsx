import { type AppSettings, type AppSettingsPatch, appSettingsSchema } from '@bureau/shared';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useRendererEvents } from '../../hooks/useRendererEvents';

interface SettingsApi {
  settings: AppSettings;
  /** Vrai une fois les préférences enregistrées lues (avant : valeurs par défaut). */
  loaded: boolean;
  update(patch: AppSettingsPatch): Promise<void>;
  reset(): Promise<void>;
  mute(conversationId: string, muted: boolean): Promise<void>;
}

const DEFAULTS = appSettingsSchema.parse({});
const SettingsContext = createContext<SettingsApi | null>(null);

/** Applique l'apparence au document (taille du texte, densité, animations). */
function applyAppearance(a: AppSettings['appearance']) {
  const root = document.documentElement;
  root.dataset['textSize'] = a.textSize;
  root.dataset['density'] = a.density;
  root.dataset['reduceMotion'] = String(a.reduceMotion);
}

/**
 * Préférences de l'application. La source de vérité est le processus principal (fichier
 * `settings.json`) : elles sont donc conservées entre les redémarrages et les mises à jour.
 */
export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings>(DEFAULTS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void window.bureau.settings.get().then((s) => {
      setSettings(s);
      setLoaded(true);
    });
  }, []);

  useEffect(() => applyAppearance(settings.appearance), [settings.appearance]);

  useRendererEvents((event) => {
    if (event.type === 'settings:changed') setSettings(event.payload);
  });

  const update = useCallback(async (patch: AppSettingsPatch) => {
    setSettings(await window.bureau.settings.update(patch));
  }, []);
  const reset = useCallback(async () => {
    setSettings(await window.bureau.settings.reset());
  }, []);
  const mute = useCallback(async (conversationId: string, muted: boolean) => {
    setSettings(await window.bureau.notifications.mute(conversationId, muted));
  }, []);

  const api = useMemo(
    () => ({ settings, loaded, update, reset, mute }),
    [settings, loaded, update, reset, mute],
  );
  return <SettingsContext.Provider value={api}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsApi {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error('useSettings doit être utilisé dans <SettingsProvider>');
  return ctx;
}
