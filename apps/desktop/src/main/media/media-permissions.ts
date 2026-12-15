/**
 * Politique d'accès aux médias (caméra, micro, capture d'écran), indépendante d'Electron pour être testée.
 *
 *  - Caméra et micro : accordés uniquement à la fenêtre de l'application (origine de confiance) ;
 *    toute autre permission reste refusée.
 *  - Capture d'écran : uniquement la source que l'utilisateur vient de choisir dans le sélecteur de
 *    l'application, valable une seule fois et pendant 15 secondes. Aucune capture « silencieuse ».
 */
export const SCREEN_CHOICE_TTL_MS = 15_000;

export function isMediaPermissionAllowed(
  permission: string,
  requestingUrl: string,
  isTrusted: (url: string) => boolean,
  mediaTypes: readonly string[] = [],
  /** Une source d'écran vient d'être choisie dans l'application (voir ScreenChoice). */
  screenChoicePending = false,
): boolean {
  if (!isTrusted(requestingUrl)) return false;
  // Capture d'écran : autorisée seulement si une source vient d'être choisie ; c'est ensuite le
  // gestionnaire getDisplayMedia qui fournit cette source précise, et elle seule.
  if (permission === 'display-capture') return screenChoicePending;
  if (permission !== 'media') return false;
  return mediaTypes.every((t) => t === 'audio' || t === 'video');
}

export class ScreenChoice {
  private choice: { sourceId: string; expiresAt: number } | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  /** Mémorise la source choisie par l'utilisateur (identifiant fourni par desktopCapturer). */
  select(sourceId: string): void {
    this.choice = { sourceId, expiresAt: this.now() + SCREEN_CHOICE_TTL_MS };
  }

  /** Un choix valide attend d'être utilisé (sans le consommer). */
  get pending(): boolean {
    return this.choice !== null && this.choice.expiresAt >= this.now();
  }

  /** Consomme le choix : utilisable une seule fois, et seulement s'il n'a pas expiré. */
  consume(): string | null {
    const c = this.choice;
    this.choice = null;
    if (!c || c.expiresAt < this.now()) return null;
    return c.sourceId;
  }
}
