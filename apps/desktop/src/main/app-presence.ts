import { app, type BrowserWindow, Menu, nativeImage, type NativeImage, Tray } from 'electron';

/**
 * Présence de l'application hors de sa fenêtre :
 *  - pastille du nombre de messages non lus sur l'icône (barre des tâches Windows, Dock, lanceur) ;
 *  - icône dans la zone de notification : fermer la fenêtre la range au lieu de quitter, pour que
 *    messages et appels (sonnerie comprise) arrivent toujours.
 */
export class AppPresence {
  private window: BrowserWindow | null = null;
  private tray: Tray | null = null;
  private unread = 0;
  private quitting = false;

  constructor(
    private readonly deps: {
      icon: string;
      /** Fermer la fenêtre la range dans la zone de notification (sinon : quitter). */
      closeToTray(): boolean;
    },
  ) {
    app.on('before-quit', () => {
      this.quitting = true;
    });
  }

  attach(win: BrowserWindow): void {
    this.window = win;
    win.on('close', (e) => {
      if (this.quitting || !this.deps.closeToTray()) return;
      e.preventDefault();
      win.hide();
    });
    win.on('closed', () => {
      if (this.window === win) this.window = null;
    });
    this.ensureTray();
    this.apply(null);
  }

  /** Nombre de non-lus, et l'image de pastille dessinée par l'interface (PNG). */
  setUnread(count: number, overlayPng: string | null, scale = 1): void {
    this.unread = count;
    this.apply(overlayPng, scale);
  }

  show(): void {
    const win = this.window;
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }

  private apply(overlayPng: string | null, scale = 1): void {
    const label =
      this.unread > 0
        ? `${this.unread} message${this.unread > 1 ? 's' : ''} non lu${this.unread > 1 ? 's' : ''}`
        : '';
    if (process.platform === 'win32') {
      // Image déclarée à l'échelle de l'écran : Windows l'affiche telle quelle, sans la redimensionner.
      let image: Electron.NativeImage | null = null;
      if (this.unread > 0 && overlayPng) {
        image = nativeImage.createEmpty();
        image.addRepresentation({ scaleFactor: scale, dataURL: overlayPng });
      }
      this.window?.setOverlayIcon(image && !image.isEmpty() ? image : null, label);
    } else {
      app.setBadgeCount(this.unread);
    }
    this.tray?.setToolTip(label ? `Mosika-Desk — ${label}` : 'Mosika-Desk');
  }

  private ensureTray(): void {
    if (this.tray) return;
    let image: NativeImage = nativeImage.createFromPath(this.deps.icon);
    if (image.isEmpty()) return;
    image = image.resize({ width: 16, height: 16, quality: 'best' });
    const tray = new Tray(image);
    tray.setToolTip('Mosika-Desk');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Ouvrir Mosika-Desk', click: () => this.show() },
        { type: 'separator' },
        { label: 'Quitter', click: () => app.quit() },
      ]),
    );
    tray.on('click', () => this.show());
    this.tray = tray;
  }
}
