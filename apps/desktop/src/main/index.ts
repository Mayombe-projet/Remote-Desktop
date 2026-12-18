import { hostname, release, tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppSettings, RendererEvent } from '@bureau/shared';
import {
  BrowserWindow,
  app,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
} from 'electron';
import trayIcon from '../../build/icon.png?asset';
import { AppPresence } from './app-presence';
import { CallRecordings } from './media/call-recordings';
import { ApiClient } from './auth/api-client';
import { ApiGateway } from './auth/api-gateway';
import { AvatarCache } from './users/avatar-cache';
import { NotificationCenter } from './notifications/notification-center';
import { AppSettingsStore } from './settings/app-settings';
import { AuthManager } from './auth/auth-manager';
import { getInstallationId } from './auth/installation';
import { EncryptedFileStore } from './auth/secret-store';
import { FileTransfers, safeFileName } from './files/file-transfers';
import { isMediaPermissionAllowed, ScreenChoice } from './media/media-permissions';
import { createIpcDispatcher, makeSenderCheck } from './ipc-dispatcher';
import { createIpcHandlers } from './ipc-handlers';
import { RealtimeClient } from './realtime/realtime-client';
import type { PhysicalRect } from './remote/control-session';
import { createInputController, type InputController } from './remote/input-controller';
import { type ConsentChoice, type IndicatorInfo, RemoteHost } from './remote/remote-host';
import { type Updater, UpdateManager } from './updates/update-manager';

/**
 * Dossier des données locales (session chiffrée, réglages, identifiant d'installation) : il garde le
 * nom d'avant le passage à « Mosika-Desk », sinon la mise à jour déconnecterait tout le monde et
 * effacerait les réglages. Ignoré quand un dossier est imposé (`--user-data-dir`, tests).
 */
const LEGACY_DATA_DIR = 'Bureau à Distance';
if (app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', join(app.getPath('appData'), LEGACY_DATA_DIR));
}

const IPC_CHANNEL = 'bureau:invoke';
/*
 * Application en arrière-plan (fenêtre cachée, réduite ou recouverte par une autre application) :
 * Chromium ne doit ni ralentir les minuteries ni suspendre l'audio, sinon la sonnerie d'un appel
 * entrant ne retentit pas. Sous Windows, une fenêtre recouverte est considérée « cachée ».
 */
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const EVENT_CHANNEL = 'bureau:event';
const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
const rendererFile = join(__dirname, '../renderer/index.html');
const isTrustedSender = makeSenderCheck(
  app.isPackaged ? undefined : devServerUrl,
  pathToFileURL(rendererFile).href,
);

/**
 * URL de l'API figée à la compilation (MAIN_VITE_API_URL), avec une valeur de dev par défaut.
 * `BUREAU_API_URL` la remplace dans une application NON empaquetée uniquement (tests de coupure réseau
 * via un relais) : une application distribuée ne peut pas être redirigée vers un autre serveur.
 */
const API_URL =
  (!app.isPackaged && process.env['BUREAU_API_URL']) ||
  (import.meta.env.MAIN_VITE_API_URL ?? 'http://localhost:3000/api/v1');
/** Socket.IO est servi par la même origine que l'API. */
const REALTIME_URL = new URL(API_URL).origin;

let mainWindow: BrowserWindow | null = null;
let presence: AppPresence | null = null;
const recordings = new CallRecordings({
  // `BUREAU_RECORDINGS_DIR` : dossier de test, application NON empaquetée uniquement.
  folder: () =>
    (!app.isPackaged && process.env['BUREAU_RECORDINGS_DIR']) ||
    join(app.getPath('documents'), 'Mosika-Desk', 'Enregistrements'),
  reveal: (path) => shell.showItemInFolder(path),
  trash: (path) => shell.trashItem(path),
});
let indicatorWindow: BrowserWindow | null = null;
/** Arrêt d'urgence du bureau à distance : Ctrl+Alt+Fin, même quand l'application n'a pas le focus. */
const STOP_SHORTCUT = 'Control+Alt+End';
const forceRelay = process.env['BUREAU_FORCE_RELAY'] === '1';
/** Argument ajouté au lancement automatique à l'ouverture de session Windows. */
const LAUNCHED_AT_LOGIN_ARG = '--launched-at-login';

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'Mosika-Desk',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111318' : '#f6f7f9',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: true,
      // Sonnerie des appels entrants sans clic préalable.
      autoplayPolicy: 'no-user-gesture-required',
      // Fenêtre réduite ou rangée : la sonnerie et le temps réel ne doivent pas être ralentis.
      backgroundThrottling: false,
    },
  });

  win.once('ready-to-show', () => {
    // Lancement automatique avec « démarrer réduit » : la fenêtre reste dans la barre des tâches.
    const quiet =
      process.argv.includes(LAUNCHED_AT_LOGIN_ARG) && services?.settings.get().system.startMinimized;
    if (quiet) win.showInactive();
    if (quiet) win.minimize();
    else win.show();
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  // Aucune navigation hors de l'application ; les liens externes s'ouvrent dans le navigateur
  // du système, uniquement en https.
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedSender(url)) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (!app.isPackaged && devServerUrl) void win.loadURL(devServerUrl);
  else void win.loadFile(rendererFile);
  return win;
}

/** Relaie un événement validé vers la fenêtre de l'application (et elle seule). */
function sendToRenderer(event: RendererEvent): void {
  const wc = mainWindow?.webContents;
  if (wc && !wc.isDestroyed() && isTrustedSender(wc.getURL())) wc.send(EVENT_CHANNEL, event);
}

/** Préférences appliquées par le système : thème natif et lancement à l'ouverture de session. */
/**
 * Miniature fournie par le système (Explorateur Windows, Quick Look sur macOS) : première page d'un
 * PDF ou d'un document, image d'une vidéo. Le fichier ne passe que par un dossier temporaire.
 */
async function systemThumbnail(bytes: Buffer, fileName: string): Promise<Buffer | null> {
  const dir = await mkdtemp(join(tmpdir(), 'bureau-apercu-'));
  const path = join(dir, safeFileName(fileName));
  try {
    await writeFile(path, bytes);
    const image = await nativeImage.createThumbnailFromPath(path, { width: 560, height: 560 });
    return image.isEmpty() ? null : image.toPNG();
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function applySystemSettings(s: AppSettings): void {
  nativeTheme.themeSource = s.appearance.theme;
  if (app.isPackaged && process.platform !== 'linux') {
    app.setLoginItemSettings({ openAtLogin: s.system.launchAtLogin, args: [LAUNCHED_AT_LOGIN_ARG] });
  }
}

function bootstrapServices() {
  const userData = app.getPath('userData');
  const settings = new AppSettingsStore(join(userData, 'settings.json'));
  applySystemSettings(settings.get());
  settings.onChange((s) => {
    applySystemSettings(s);
    sendToRenderer({ type: 'settings:changed', payload: s });
  });
  const installationId = getInstallationId(join(userData, 'installation.json'));
  const api = new ApiClient(API_URL);
  const auth = new AuthManager(
    api,
    new EncryptedFileStore(join(userData, 'session.bin'), safeStorage),
    () => ({
      installationId,
      name: hostname().slice(0, 64) || 'Ordinateur',
      platform: process.platform,
      osVersion: release().slice(0, 64),
      appVersion: app.getVersion(),
    }),
  );
  const gateway = new ApiGateway(api, auth);
  const realtime = new RealtimeClient({
    url: REALTIME_URL,
    getToken: async () => {
      const t = await auth.getAccessToken();
      return t.ok ? t.data : null;
    },
    getUserId: () => auth.currentUserId,
    onUnauthorized: () => auth.expire(),
    emit: sendToRenderer,
    onEvent: (event) => {
      notifications.handle(event);
      if (event.type === 'user:email-verified') auth.markEmailVerified(event.payload.userId);
      else if (event.type === 'remote:request') void remoteHost.onRequest(event.payload.session);
      else if (event.type === 'remote:terminated') remoteHost.onTerminated(event.payload.sessionId);
      else if (event.type === 'realtime:status') remoteHost.onConnectivity(event.payload.connected);
    },
  });

  let inputDriver: InputController | null = null;
  const remoteHost: RemoteHost = new RemoteHost({
    gateway,
    askConsent,
    prepareCapture,
    indicator: { show: showIndicator, close: closeIndicator },
    shortcut: {
      register: (onStop) => {
        if (!globalShortcut.register(STOP_SHORTCUT, onStop)) {
          console.warn(`Raccourci ${STOP_SHORTCUT} indisponible (déjà pris par une autre application).`);
        }
      },
      unregister: () => globalShortcut.unregister(STOP_SHORTCUT),
    },
    // Pilote chargé à la première entrée : rien n'est chargé tant qu'aucune session n'est acceptée.
    input: () => (inputDriver ??= createInputController(process.env['BUREAU_INPUT_DRIVER'], app.isPackaged)),
    emit: sendToRenderer,
    log: (message) => console.info(`[bureau-distant] ${message}`),
    iceTransportPolicy: forceRelay ? 'relay' : 'all',
  });
  ipcMain.on('remote:indicator-stop', (event) => {
    if (indicatorWindow && event.sender === indicatorWindow.webContents) void remoteHost.stop();
  });

  const transfers = new FileTransfers({
    gateway,
    chooseFileToUpload: async () => {
      const options = { title: 'Choisir un fichier à envoyer', properties: ['openFile' as const] };
      const r = mainWindow
        ? await dialog.showOpenDialog(mainWindow, options)
        : await dialog.showOpenDialog(options);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    chooseSavePath: async (suggestedName) => {
      const options = {
        title: 'Enregistrer le fichier',
        defaultPath: join(app.getPath('downloads'), suggestedName),
      };
      const r = mainWindow
        ? await dialog.showSaveDialog(mainWindow, options)
        : await dialog.showSaveDialog(options);
      return r.canceled ? null : (r.filePath ?? null);
    },
    emit: (payload) => sendToRenderer({ type: 'file:transfer', payload }),
    thumbnail: process.platform === 'linux' ? undefined : systemThumbnail,
  });

  // Le temps réel suit l'état de la session.
  auth.onSessionChange(({ authenticated, expired }) => {
    if (authenticated) realtime.start();
    else {
      realtime.stop();
      void remoteHost.stop();
    }
    if (expired) {
      sendToRenderer({
        type: 'auth:expired',
        payload: { message: 'Votre session a expiré ou a été fermée. Reconnectez-vous.' },
      });
    }
  });

  const updates = new UpdateManager({
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    updater: () => (require('electron-updater') as { autoUpdater: Updater }).autoUpdater,
    feedUrl: import.meta.env.MAIN_VITE_UPDATE_URL,
    packaged: app.isPackaged,
    emit: (state) => {
      sendToRenderer({ type: 'app:update', payload: state });
      // Téléchargée et vérifiée : prévenir l'utilisateur, qui choisit quand redémarrer.
      if (state.status === 'ready') notifications.updateReady(state.version);
    },
    log: (message) => console.warn(`[mises-a-jour] ${message}`),
  });

  const avatars = new AvatarCache(gateway);
  const notifications = new NotificationCenter({
    window: () => mainWindow,
    settings,
    gateway,
    myUserId: () => auth.currentUserId,
    navigate: (target) => sendToRenderer({ type: 'app:navigate', payload: target }),
    chime: (urgent) => sendToRenderer({ type: 'app:chime', payload: { urgent } }),
    callAction: (callId, action) =>
      sendToRenderer({ type: 'call:popup-action', payload: { callId, action } }),
  });
  return { auth, gateway, realtime, transfers, remoteHost, updates, avatars, notifications, settings };
}

/**
 * Consentement du propriétaire : boîte de dialogue NATIVE (hors de l'interface web), refus par
 * défaut, fermée automatiquement si la demande expire ou est annulée.
 */
async function askConsent(remote: RemoteSessionLike, signal: AbortSignal): Promise<ConsentChoice> {
  const who = remote.controller.user.fullName;
  const from = remote.controller.device ? ` depuis « ${remote.controller.device.name} »` : '';
  const options = {
    type: 'warning' as const,
    title: 'Demande de contrôle à distance',
    message: `${who} (@${remote.controller.user.username}) demande à accéder à cet ordinateur${from}.`,
    detail:
      'La vue montre tout votre écran principal. Le contrôle permet d’utiliser la souris et le clavier. ' +
      `Vous pourrez arrêter à tout moment avec le bouton « Arrêter » ou ${'Ctrl+Alt+Fin'}. ` +
      'N’acceptez que si vous connaissez cette personne et attendez sa demande.',
    buttons: ['Refuser', 'Autoriser la vue seulement', 'Autoriser la vue et le contrôle'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    signal,
  };
  const win = mainWindow;
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.flashFrame(true);
  }
  try {
    const { response } = win
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options);
    if (signal.aborted) return 'reject';
    return response === 2 ? 'full' : response === 1 ? 'view' : 'reject';
  } finally {
    win?.flashFrame(false);
  }
}

type RemoteSessionLike = Parameters<RemoteHost['onRequest']>[0];

/**
 * Diffusion de l'écran principal : la source est pré-sélectionnée (usage unique, 15 s) pour la
 * requête getDisplayMedia de l'interface. Renvoie les limites de l'écran en pixels physiques,
 * unité attendue par le pilote d'entrées.
 */
async function prepareCapture(): Promise<PhysicalRect> {
  const primary = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 0, height: 0 },
  });
  const source = sources.find((s) => s.display_id === String(primary.id)) ?? sources[0];
  diagnostic(
    `contrôle à distance : écran principal ${primary.id} (${primary.bounds.width}×${primary.bounds.height}, ` +
      `échelle ${primary.scaleFactor}) ; sources : ${sources.map((s) => `${s.id}[${s.display_id || '?'}]`).join(', ')} ; ` +
      `retenue : ${source?.id ?? 'aucune'}`,
  );
  if (!source) throw new Error('Aucun écran à diffuser');
  screenChoice.select(source.id);
  // macOS : le pilote travaille en points (= DIP). Windows/Linux : pixels physiques.
  const rect = process.platform === 'darwin' ? primary.bounds : screen.dipToScreenRect(null, primary.bounds);
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

/** Bandeau permanent, toujours au premier plan, en haut au centre de l'écran principal. */
function showIndicator(info: IndicatorInfo): void {
  closeIndicator();
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(640, area.width - 40);
  const win = new BrowserWindow({
    width,
    height: 48,
    x: Math.round(area.x + (area.width - width) / 2),
    y: area.y + 8,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    show: false,
    title: 'Contrôle à distance en cours',
    backgroundColor: '#b4241c',
    webPreferences: {
      preload: join(__dirname, '../preload/indicator.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true);
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.once('did-finish-load', () => {
    win.webContents.send('remote:indicator-info', info);
    win.showInactive();
  });
  // Fermer l'indicateur (Alt+F4…) revient à arrêter la session.
  win.on('closed', () => {
    if (indicatorWindow === win) {
      indicatorWindow = null;
      void services?.remoteHost.stop();
    }
  });
  indicatorWindow = win;
  if (!app.isPackaged && devServerUrl) void win.loadURL(new URL('indicator.html', devServerUrl).href);
  else void win.loadFile(join(__dirname, '../renderer/indicator.html'));
}

function closeIndicator(): void {
  const win = indicatorWindow;
  indicatorWindow = null;
  if (win && !win.isDestroyed()) win.close();
}

function registerIpc(services: ReturnType<typeof bootstrapServices>): void {
  const dispatch = createIpcDispatcher(
    createIpcHandlers({
      ...services,
      appInfo: () => ({
        version: app.getVersion(),
        platform: process.platform,
        electron: process.versions.electron,
      }),
      setTheme: (mode) => {
        services.settings.update({ appearance: { theme: mode } });
        return { shouldUseDarkColors: nativeTheme.shouldUseDarkColors };
      },
      copyText: (text) => clipboard.writeText(text),
      setBadge: (count, overlay, scale) => presence?.setUnread(count, overlay, scale),
      recordings,
      openFolder: (path) => shell.openPath(path),
      forceRelay,
      listScreenSources: async () => {
        const sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 320, height: 180 },
        });
        return sources.map((s) => ({
          id: s.id,
          name: s.name,
          kind: s.id.startsWith('screen:') ? ('screen' as const) : ('window' as const),
          thumbnail: s.thumbnail.toDataURL(),
        }));
      },
      selectScreenSource: (sourceId) => screenChoice.select(sourceId),
      reveal: (path) => shell.showItemInFolder(path),
    }),
    isTrustedSender,
  );
  ipcMain.handle(IPC_CHANNEL, (event, channel: unknown, payload: unknown) =>
    dispatch(event.senderFrame?.url ?? '', channel, payload),
  );
}

const screenChoice = new ScreenChoice();
let services: ReturnType<typeof bootstrapServices> | null = null;

/**
 * « mosika-rec://local/<nom>.webm » : sert UNIQUEMENT les fichiers du dossier des enregistrements
 * (nom seul, sans chemin), avec la prise en charge des plages d'octets pour pouvoir avancer dans la vidéo.
 */
function registerRecordingProtocol(): void {
  protocol.handle('mosika-rec', (request) => {
    const url = new URL(request.url);
    const path = url.host === 'local' ? recordings.resolve(decodeURIComponent(url.pathname.slice(1))) : null;
    if (!path) return new Response('Introuvable', { status: 404 });
    return net.fetch(pathToFileURL(path).toString(), { headers: request.headers });
  });
}

function hardenSession(): void {
  // Tout est refusé, sauf caméra et micro pour la fenêtre de l'application (appels).
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    const mediaTypes = 'mediaTypes' in details ? (details.mediaTypes ?? []) : [];
    const url = details.requestingUrl ?? wc.getURL();
    const allowed = isMediaPermissionAllowed(
      permission,
      url,
      isTrustedSender,
      mediaTypes,
      screenChoice.pending,
    );
    if (!allowed && (permission === 'media' || permission === 'display-capture')) {
      diagnostic(
        `autorisation « ${permission} » refusée (${mediaTypes.join('+') || 'sans type'}) pour ${url}`,
      );
    }
    callback(allowed);
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
    isMediaPermissionAllowed(
      permission,
      requestingOrigin,
      (origin) => isTrustedSender(origin) || isTrustedOrigin(origin),
      [],
      screenChoice.pending,
    ),
  );
  // Partage d'écran : seule la source choisie par l'utilisateur dans le sélecteur est fournie.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const sourceId = screenChoice.consume();
    const frameUrl = request.frame?.url ?? '';
    if (!sourceId || !isTrustedSender(frameUrl)) {
      diagnostic(
        `capture refusée : ${!sourceId ? 'aucune source présélectionnée (ou délai de 15 s dépassé)' : `page non reconnue (${frameUrl})`}`,
      );
      callback({});
      return;
    }
    desktopCapturer.getSources({ types: ['screen', 'window'] }).then(
      (sources) => {
        // Plusieurs écrans : l'identifiant d'une source peut changer entre deux énumérations
        // (écran branché, débranché, réordonné) ; on se rabat alors sur l'écran principal.
        const primaryId = String(screen.getPrimaryDisplay().id);
        const source =
          sources.find((s) => s.id === sourceId) ??
          (sourceId.startsWith('screen:') ? sources.find((s) => s.display_id === primaryId) : undefined);
        if (!source) {
          diagnostic(
            `capture refusée : source ${sourceId} introuvable parmi ${sources
              .filter((s) => s.id.startsWith('screen:'))
              .map((s) => `${s.id}[${s.display_id || '?'}]`)
              .join(', ')}`,
          );
        } else if (source.id !== sourceId) diagnostic(`capture : ${sourceId} remplacée par ${source.id}`);
        callback(source ? { video: source } : {});
      },
      (err: unknown) => {
        diagnostic(`capture refusée : énumération des écrans impossible (${String(err)})`);
        callback({});
      },
    );
  });
}

/** Origine de la fenêtre (les vérifications de permission ne fournissent que l'origine). */
/**
 * Journal de diagnostic (%APPDATA%/<application>/logs/diagnostic.log) : l'application installée n'a
 * pas de console, ce fichier permet de comprendre un échec rapporté par un utilisateur.
 */
function diagnostic(message: string): void {
  const line = `${new Date().toISOString()} ${message}\n`;
  console.warn(message);
  try {
    const dir = app.getPath('logs');
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, 'diagnostic.log'), line);
  } catch {
    // Journal facultatif : ne jamais faire échouer l'application pour lui.
  }
}

function isTrustedOrigin(origin: string): boolean {
  if (!app.isPackaged && devServerUrl) return origin === new URL(devServerUrl).origin;
  return origin === 'file://' || origin === 'file:///';
}

// Une seule instance : évite deux processus capables de piloter la machine.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  // Lecture des enregistrements dans l'application (« mosika-rec://local/<nom>.webm »).
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'mosika-rec',
      privileges: { stream: true, supportFetchAPI: true, standard: true, secure: true },
    },
  ]);

  // Windows n'affiche les notifications que pour une application identifiée (même valeur qu'à l'installation).
  if (process.platform === 'win32')
    app.setAppUserModelId(app.isPackaged ? 'com.bureau-a-distance.desktop' : process.execPath);

  void app.whenReady().then(() => {
    // Pas de barre de menus (File, Edit, View, Window) : toute l'interface est dans l'application.
    // Copier, coller et annuler restent disponibles au clavier dans les champs de saisie.
    Menu.setApplicationMenu(null);
    hardenSession();
    registerRecordingProtocol();
    services = bootstrapServices();
    registerIpc(services);
    mainWindow = createMainWindow();
    services.notifications.attach(mainWindow);
    presence = new AppPresence({
      icon: trayIcon,
      closeToTray: () => services?.settings.get().system.closeToTray ?? true,
    });
    presence.attach(mainWindow);
    services.updates.start();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
        services?.notifications.attach(mainWindow);
        presence?.attach(mainWindow);
      }
    });
    app.on('before-quit', () => {
      services?.updates.stop();
      void services?.remoteHost.stop();
      services?.realtime.stop();
    });
    app.on('will-quit', () => {
      globalShortcut.unregisterAll();
      recordings.closeAll();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
