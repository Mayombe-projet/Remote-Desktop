import { BrowserWindow, screen } from 'electron';
import type { Call } from '@bureau/shared';

export type CallPopupAction = 'accept' | 'accept-audio' | 'reject';

export const CALL_POPUP_HEIGHT = 150;
const WIDTH = 380;
const MARGIN = 16;

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');

/** Page autonome de la carte d'appel : HTML et CSS seulement (JavaScript désactivé). */
function page(call: Call): string {
  const video = call.type === 'VIDEO';
  const name = escape(call.initiator.fullName);
  const group = call.title !== call.initiator.fullName ? escape(call.title) : null;
  const kind = video ? 'Appel vidéo entrant' : 'Appel audio entrant';
  const phone =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.46.57 3.6a1 1 0 0 1-.25 1z"/></svg>';
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${kind} · ${name}</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; overflow: hidden; }
  body {
    font: 14px/1.35 "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
    color: #eef6f1; background: #0f2e25;
    border: 1px solid #24523f; border-radius: 12px;
    padding: 16px; display: grid; gap: 14px;
    -webkit-app-region: drag; user-select: none;
  }
  .who { display: flex; align-items: center; gap: 14px; min-width: 0; }
  .avatar {
    position: relative; flex: none; width: 52px; height: 52px; border-radius: 50%;
    display: grid; place-items: center; font-weight: 700; font-size: 18px;
    background: #2b6a51; color: #f2f8f4;
  }
  .avatar::after {
    content: ""; position: absolute; inset: -5px; border-radius: 50%;
    border: 2px solid #5cc79a; animation: pulse 1.6s ease-out infinite;
  }
  @keyframes pulse { from { transform: scale(.92); opacity: 1; } to { transform: scale(1.25); opacity: 0; } }
  @media (prefers-reduced-motion: reduce) { .avatar::after { animation: none; opacity: .6; } }
  .text { min-width: 0; }
  .app { font-size: 12px; color: #9cc5b2; }
  .name { font-size: 17px; font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .kind { color: #cfe3d8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .actions { display: flex; gap: 8px; -webkit-app-region: no-drag; }
  a {
    flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 7px;
    height: 38px; padding: 0 12px; border-radius: 19px; text-decoration: none;
    font-weight: 600; color: #fff; white-space: nowrap; cursor: default;
  }
  a svg { width: 16px; height: 16px; fill: currentColor; }
  .accept { background: #1f9d6b; }
  .accept:hover { background: #22b07a; }
  .alt { background: #24523f; color: #e4f1ea; }
  .alt:hover { background: #2d6550; }
  .reject { background: #d64545; }
  .reject:hover { background: #e25555; }
  .reject svg { transform: rotate(135deg); }
  a:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
</style></head><body>
  <div class="who">
    <div class="avatar" aria-hidden="true">${escape(initials(call.initiator.fullName))}</div>
    <div class="text">
      <div class="app">Mosika-Desk</div>
      <div class="name">${name}</div>
      <div class="kind">${kind}${group ? ` · ${group}` : ''}</div>
    </div>
  </div>
  <div class="actions">
    <a class="accept" href="mosika-call:accept">${phone}Décrocher</a>
    ${video ? '<a class="alt" href="mosika-call:accept-audio">Sans caméra</a>' : ''}
    <a class="reject" href="mosika-call:reject">${phone}Refuser</a>
  </div>
</body></html>`;
}

/**
 * Carte d'appel entrant compacte, en bas à droite de l'écran, au-dessus de toutes les applications :
 * on peut décrocher ou refuser même quand Mosika-Desk est réduit, rangé ou derrière une autre
 * fenêtre. Elle ne prend pas le clavier (pas de saisie interrompue) et n'exécute aucun script : les
 * boutons sont des liens `mosika-call:` interceptés ici.
 */
export class CallPopup {
  private win: BrowserWindow | null = null;
  private callId: string | null = null;

  constructor(private readonly onAction: (callId: string, action: CallPopupAction) => void) {}

  get shownCallId(): string | null {
    return this.callId;
  }

  show(call: Call): void {
    this.close();
    const height = CALL_POPUP_HEIGHT;
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const win = new BrowserWindow({
      width: WIDTH,
      height,
      x: area.x + area.width - WIDTH - MARGIN,
      y: area.y + area.height - height - MARGIN,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#0f2e25',
      title: 'Appel entrant',
      webPreferences: {
        javascript: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e, url) => {
      e.preventDefault();
      const action = url.replace(/^mosika-call:/, '');
      if (action !== 'accept' && action !== 'accept-audio' && action !== 'reject') return;
      const id = this.callId;
      this.close();
      if (id) this.onAction(id, action);
    });
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.showInactive();
    });
    win.on('closed', () => {
      if (this.win === win) {
        this.win = null;
        this.callId = null;
      }
    });
    this.win = win;
    this.callId = call.id;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page(call))}`);
  }

  /** Ferme la carte (de cet appel seulement si `callId` est donné). */
  close(callId?: string): void {
    if (callId && callId !== this.callId) return;
    const win = this.win;
    this.win = null;
    this.callId = null;
    if (win && !win.isDestroyed()) win.destroy();
  }
}
