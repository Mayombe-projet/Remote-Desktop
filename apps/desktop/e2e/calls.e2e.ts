import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _electron as electron,
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
  test,
} from '@playwright/test';

/**
 * Scénarios 5 et 6 (critères d'acceptation) avec deux applications réelles, caméra et micro simulés par
 * Chromium, PeerServer et coturn réels :
 *  - appel vidéo : sonnerie, acceptation, images reçues des deux côtés, micro coupé, raccrochage, historique ;
 *  - partage d'écran via le sélecteur ;
 *  - appel audio forcé par le relais TURN (réseau restrictif simulé).
 */
/** Propriétés lues dans la page (les types du navigateur ne sont pas chargés dans la configuration Node). */
type MediaEl = { videoWidth: number; currentTime: number; paused: boolean; srcObject: unknown };

const appDir = join(__dirname, '..');
const API = process.env['MAIN_VITE_API_URL'] ?? 'http://localhost:3000/api/v1';
const PASSWORD = 'une phrase de passe solide';
const FAKE_MEDIA = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];
const openApps: ElectronApplication[] = [];
const dirs: string[] = [];

interface Account {
  username: string;
  fullName: string;
}

async function api<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}`);
  return (res.status === 204 ? null : await res.json()) as T;
}

/** Deux comptes et une conversation privée entre eux. */
async function pair(tag: string): Promise<[Account, Account]> {
  const s = Date.now().toString(36);
  const a = { username: `a_${tag}_${s}`, fullName: `Alice ${tag} ${s}` };
  const b = { username: `b_${tag}_${s}`, fullName: `Bob ${tag} ${s}` };
  const ids: string[] = [];
  for (const u of [a, b]) {
    const r = await api<{ user: { id: string } }>('POST', '/auth/register', {
      email: `${u.username}@example.com`,
      username: u.username,
      fullName: u.fullName,
      password: PASSWORD,
    });
    ids.push(r.user.id);
  }
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: a.username,
    password: PASSWORD,
    device: {
      installationId: crypto.randomUUID(),
      name: 'setup',
      platform: 'win32',
      osVersion: '10',
      appVersion: '0.1.0',
    },
  });
  await api('POST', '/conversations', { type: 'DIRECT', userId: ids[1] }, login.accessToken);
  return [a, b];
}

async function launchAs(
  account: Account,
  env: Record<string, string> = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  const dir = mkdtempSync(join(tmpdir(), 'bureau-e2e-'));
  dirs.push(dir);
  const app = await electron.launch({
    args: [appDir, `--user-data-dir=${dir}`, ...FAKE_MEDIA],
    env: { ...(process.env as Record<string, string>), ...env },
  });
  openApps.push(app);
  const page = await app.firstWindow();
  await page.getByLabel("E-mail ou nom d'utilisateur").fill(account.username);
  await page.getByLabel('Mot de passe').fill(PASSWORD);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByTestId('realtime-status')).toHaveText('Connecté');
  // L'application s'ouvre sur l'Accueil ; les scénarios partent de la messagerie.
  await page.getByRole('button', { name: /^Conversations/ }).click();
  return { app, page };
}

/** Vrai si la vidéo reçoit réellement des images (dimensions connues et lecture qui avance). */
async function isPlaying(video: Locator): Promise<boolean> {
  const first = await video.evaluate((v) => ({
    w: (v as unknown as MediaEl).videoWidth,
    t: (v as unknown as MediaEl).currentTime,
  }));
  await new Promise((r) => setTimeout(r, 600));
  const second = await video.evaluate((v) => (v as unknown as MediaEl).currentTime);
  return first.w > 0 && second > first.t;
}

test.beforeAll(async () => {
  const health = await fetch(`${API}/health/ready`).catch(() => null);
  if (!health?.ok) throw new Error(`API indisponible sur ${API} : npm run start:e2e -w @bureau/api`);
  const peer = await fetch('http://localhost:9100/').catch(() => null);
  if (!peer?.ok) throw new Error('PeerServer indisponible sur :9100 : npm run start -w @bureau/peer-server');
});

test.afterAll(async () => {
  await Promise.all(openApps.map((a) => a.close().catch(() => undefined)));
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('Scénarios 5 et 6 : appel vidéo, micro coupé, partage d’écran, raccrochage, historique', async () => {
  const [alice, bob] = await pair('video');
  const A = await launchAs(alice);
  const B = await launchAs(bob);

  // Alice appelle Bob en vidéo depuis la conversation.
  await A.page.getByTestId('conversation-item').filter({ hasText: bob.fullName }).click();
  await A.page.getByRole('button', { name: 'Appel vidéo' }).click();
  await expect(A.page.getByTestId('call-view')).toBeVisible();

  // Bob est appelé et accepte.
  const incoming = B.page.getByTestId('incoming-call');
  await expect(incoming).toContainText(alice.fullName);
  await expect(incoming).toContainText('Appel vidéo entrant');
  await incoming.getByRole('button', { name: 'Accepter' }).click();

  // Les images arrivent réellement des deux côtés.
  for (const side of [A.page, B.page]) {
    const remote = side.getByTestId('remote-video');
    await expect(remote).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => isPlaying(remote), { timeout: 15_000 }).toBe(true);
    await expect(side.getByTestId('connection-route')).toContainText(/Connexion directe|Relais TURN/);
  }

  // Bob coupe son micro : Alice le voit.
  await B.page.getByRole('button', { name: 'Couper le micro' }).click();
  await expect(A.page.getByTestId('remote-muted')).toBeVisible();

  // Scénario 6 : Alice partage son écran via le sélecteur ; Bob reçoit l'image.
  await A.page.getByRole('button', { name: "Partager l'écran" }).click();
  await A.page.getByTestId('screen-source').first().click();
  await expect(A.page.getByTestId('sharing-indicator')).toBeVisible();
  const screen = B.page.getByTestId('remote-screen');
  await expect(screen).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => isPlaying(screen), { timeout: 15_000 }).toBe(true);
  await A.page.getByRole('button', { name: 'Arrêter le partage' }).click();
  await expect(screen).toHaveCount(0, { timeout: 15_000 });

  // Alice raccroche : l'appel se termine chez Bob.
  await A.page.getByRole('button', { name: 'Raccrocher' }).click();
  await expect(B.page.getByTestId('call-view')).toHaveCount(0);
  await expect(B.page.getByTestId('call-notice')).toContainText('Appel terminé');

  // Historique chez Bob.
  await B.page.getByRole('button', { name: 'Appels' }).click();
  await expect(B.page.getByTestId('call-history-item').first()).toContainText('Appel entrant');
});

test('Scénario 5 (réseau restrictif) : appel audio entièrement relayé par TURN', async () => {
  const [alice, bob] = await pair('turn');
  const relay = { BUREAU_FORCE_RELAY: '1' };
  const A = await launchAs(alice, relay);
  const B = await launchAs(bob, relay);

  await A.page.getByTestId('conversation-item').filter({ hasText: bob.fullName }).click();
  await A.page.getByRole('button', { name: 'Appel audio' }).click();
  await B.page.getByTestId('incoming-call').getByRole('button', { name: 'Accepter' }).click();

  for (const side of [A.page, B.page]) {
    await expect(side.getByTestId('connection-route')).toHaveText(/Relais TURN/, { timeout: 25_000 });
    // Le flux audio distant est bien reçu et lu.
    await expect
      .poll(
        () =>
          side
            .locator('audio')
            .evaluateAll((els) =>
              els.some(
                (a) => !(a as unknown as MediaEl).paused && (a as unknown as MediaEl).srcObject !== null,
              ),
            ),
        { timeout: 15_000 },
      )
      .toBe(true);
  }

  // Refus et sonnerie manquée sont couverts par les tests d'intégration ; on raccroche proprement.
  await B.page.getByRole('button', { name: 'Raccrocher' }).click();
  await expect(A.page.getByTestId('call-view')).toHaveCount(0);
});

test('Enregistrement d’un appel : fichier WebM sur le disque, l’interlocuteur est averti', async () => {
  const [alice, bob] = await pair('rec');
  const recDir = mkdtempSync(join(tmpdir(), 'bureau-rec-'));
  dirs.push(recDir);
  const A = await launchAs(alice, { BUREAU_RECORDINGS_DIR: recDir });
  const B = await launchAs(bob);

  await A.page.getByTestId('conversation-item').filter({ hasText: bob.fullName }).click();
  await A.page.getByRole('button', { name: 'Appel audio' }).click();
  await B.page.getByTestId('incoming-call').getByRole('button', { name: 'Accepter' }).click();
  await expect(A.page.getByTestId('call-view')).toContainText(/\d\d:\d\d/);

  // Alice enregistre : les deux voient le voyant, Bob sait qui enregistre.
  await A.page.getByRole('button', { name: 'Enregistrer l’appel' }).click();
  await expect(A.page.getByTestId('recording-indicator')).toContainText('Vous enregistrez l’appel');
  await expect(B.page.getByTestId('recording-indicator')).toContainText(
    `${alice.fullName} enregistre l’appel`,
  );
  await A.page.waitForTimeout(5_000);
  await A.page.getByRole('button', { name: 'Arrêter l’enregistrement' }).click();
  await expect(B.page.getByTestId('recording-indicator')).toBeHidden();
  await expect(A.page.getByTestId('recording-saved')).toContainText('Enregistrement sauvegardé');

  // Un fichier WebM non vide est écrit.
  const files = readdirSync(recDir);
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/^Appel .+\.webm$/);
  const bytes = readFileSync(join(recDir, files[0] ?? ''));
  expect(bytes.byteLength).toBeGreaterThan(10_000);
  expect(bytes.subarray(0, 4).toString('hex')).toBe('1a45dfa3'); // en-tête EBML (WebM)

  // La page Enregistrements liste le fichier et le lit dans l'application.
  await A.page.getByTestId('recording-saved').getByRole('button', { name: 'OK' }).click();
  await A.page.getByRole('button', { name: 'Raccrocher' }).click();
  await A.page.getByRole('button', { name: /^Enregistrements/ }).click();
  await expect(A.page.getByTestId('recording-item')).toHaveCount(1);
  await expect(A.page.getByTestId('recording-item')).toContainText(bob.fullName);
  const player = A.page.getByTestId('recording-player');
  await expect
    .poll(() => player.evaluate((v) => (v as unknown as MediaEl & { duration: number }).duration))
    .toBeGreaterThan(3);

  // Supprimer : à la corbeille, la liste se vide.
  await A.page.getByRole('button', { name: 'Supprimer' }).click();
  await A.page.getByRole('button', { name: 'Mettre à la corbeille' }).click();
  await expect(A.page.getByTestId('recordings-empty')).toBeVisible();
  expect(readdirSync(recDir)).toHaveLength(0);

  // Raccrocher pendant un enregistrement le finalise aussi.
  await A.page.getByRole('button', { name: /^Conversations/ }).click();
  await A.page.getByTestId('conversation-item').filter({ hasText: bob.fullName }).click();
  await A.page.getByRole('button', { name: 'Appel audio' }).click();
  await B.page.getByTestId('incoming-call').getByRole('button', { name: 'Accepter' }).click();
  await expect(A.page.getByTestId('call-view')).toContainText(/\d\d:\d\d/);
  await A.page.getByRole('button', { name: 'Enregistrer l’appel' }).click();
  await expect(A.page.getByTestId('recording-indicator')).toBeVisible();
  await A.page.waitForTimeout(2_500);
  await A.page.getByRole('button', { name: 'Raccrocher' }).click();
  await expect.poll(() => readdirSync(recDir).length).toBe(1);
});

test('Note vocale : enregistrée dans la zone de saisie, reçue et lue par l’interlocuteur', async () => {
  const [alice, bob] = await pair('voice');
  const A = await launchAs(alice);
  const B = await launchAs(bob);
  await A.page.getByTestId('conversation-item').filter({ hasText: bob.fullName }).click();
  await B.page.getByTestId('conversation-item').filter({ hasText: alice.fullName }).click();

  // Zone vide : le bouton d'envoi est le micro.
  await A.page.getByRole('button', { name: 'Enregistrer une note vocale' }).click();
  await expect(A.page.getByTestId('voice-recorder')).toContainText(/0:0[2-9]/);
  // Annuler n'envoie rien.
  await A.page.getByRole('button', { name: 'Annuler la note vocale' }).click();
  await expect(A.page.getByTestId('voice-recorder')).toBeHidden();

  await A.page.getByRole('button', { name: 'Enregistrer une note vocale' }).click();
  await expect(A.page.getByTestId('voice-recorder')).toContainText(/0:0[3-9]/);
  await A.page.getByRole('button', { name: 'Envoyer la note vocale' }).click();

  // Bob la reçoit et l'écoute : la durée (≈ 3 s) s'affiche et la lecture avance.
  const note = B.page.getByTestId('voice-note');
  await expect(note).toBeVisible();
  await note.getByRole('button', { name: 'Écouter la note vocale' }).click();
  await expect(note).toContainText(/\/ 0:0[2-9]/);
  await expect(note.getByRole('button', { name: 'Mettre en pause' })).toBeVisible();
  await expect(A.page.getByTestId('voice-note')).toBeVisible();
});

test('Groupe : un membre qui a refusé voit l’appel en cours et le rejoint', async () => {
  const [alice, bob] = await pair('grp');
  const s = Date.now().toString(36);
  const carol = { username: `c_grp_${s}`, fullName: `Carol grp ${s}` };
  const { user } = await api<{ user: { id: string } }>('POST', '/auth/register', {
    email: `${carol.username}@example.com`,
    username: carol.username,
    fullName: carol.fullName,
    password: PASSWORD,
  });
  const ids = await Promise.all(
    [bob].map(async (u) => {
      const l = await api<{ accessToken: string; user: { id: string } }>('POST', '/auth/login', {
        identifier: u.username,
        password: PASSWORD,
        device: {
          installationId: crypto.randomUUID(),
          name: 'setup',
          platform: 'win32',
          osVersion: '10',
          appVersion: '0.1.0',
        },
      });
      return l.user.id;
    }),
  );
  const owner = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: alice.username,
    password: PASSWORD,
    device: {
      installationId: crypto.randomUUID(),
      name: 'setup',
      platform: 'win32',
      osVersion: '10',
      appVersion: '0.1.0',
    },
  });
  const title = `Équipe ${s}`;
  await api(
    'POST',
    '/conversations',
    { type: 'GROUP', title, memberIds: [...ids, user.id] },
    owner.accessToken,
  );

  const A = await launchAs(alice);
  const B = await launchAs(bob);
  const C = await launchAs(carol);
  await A.page.getByTestId('conversation-item').filter({ hasText: title }).click();
  await C.page.getByTestId('conversation-item').filter({ hasText: title }).click();
  await A.page.getByRole('button', { name: 'Appel audio' }).click();
  await B.page.getByTestId('incoming-call').getByRole('button', { name: 'Accepter' }).click();
  await C.page.getByTestId('incoming-call').getByRole('button', { name: 'Refuser' }).first().click();

  // Carol voit l'appel en cours dans le groupe, avec qui y participe, et le rejoint.
  const banner = C.page.getByTestId('ongoing-call');
  await expect(banner).toContainText('Appel audio en cours');
  await expect(banner).toContainText('2 participants');
  await expect(C.page.getByRole('button', { name: 'Appel audio' })).toBeDisabled();
  await banner.getByRole('button', { name: 'Rejoindre' }).click();
  await expect(C.page.getByTestId('call-view')).toBeVisible();
  await expect(banner).toBeHidden();
  // Alice et Bob la voient arriver.
  await expect(A.page.getByTestId('call-view')).toContainText(carol.fullName);
  await expect(B.page.getByTestId('call-view')).toContainText(carol.fullName);
});

test('Groupes : seuls les membres les voient ; un membre retiré le perd aussitôt', async () => {
  const [alice, bob] = await pair('vis');
  const s = Date.now().toString(36);
  const carol = { username: `c_vis_${s}`, fullName: `Carol vis ${s}` };
  await api('POST', '/auth/register', {
    email: `${carol.username}@example.com`,
    username: carol.username,
    fullName: carol.fullName,
    password: PASSWORD,
  });
  const device = () => ({
    installationId: crypto.randomUUID(),
    name: 'setup',
    platform: 'win32',
    osVersion: '10',
    appVersion: '0.1.0',
  });
  const owner = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: alice.username,
    password: PASSWORD,
    device: device(),
  });
  const bobLogin = await api<{ user: { id: string } }>('POST', '/auth/login', {
    identifier: bob.username,
    password: PASSWORD,
    device: device(),
  });
  const title = `Secret ${s}`;
  const g = await api<{ conversation: { id: string } }>(
    'POST',
    '/conversations',
    { type: 'GROUP', title, memberIds: [bobLogin.user.id] },
    owner.accessToken,
  );

  const B = await launchAs(bob);
  const C = await launchAs(carol);
  // Carol n'est pas membre : le groupe n'existe pas pour elle (liste, filtre « Groupes », recherche).
  await C.page.getByRole('radio', { name: 'Groupes' }).check();
  await expect(C.page.getByTestId('conversation-item')).toHaveCount(0);
  await C.page.getByPlaceholder('Rechercher une conversation').fill('Secret');
  await expect(C.page.getByTestId('conversation-item')).toHaveCount(0);

  // Bob le voit et l'ouvre ; Alice le retire : le groupe disparaît chez lui sans recharger.
  const item = B.page.getByTestId('conversation-item').filter({ hasText: title });
  await item.click();
  await expect(B.page.getByRole('heading', { name: title })).toBeVisible();
  await api(
    'DELETE',
    `/conversations/${g.conversation.id}/members/${bobLogin.user.id}`,
    undefined,
    owner.accessToken,
  );
  await expect(item).toHaveCount(0);
  await expect(B.page.getByRole('heading', { name: title })).toHaveCount(0);
});

test('Appel reçu application réduite ou rangée : carte d’appel flottante, décrocher ou refuser', async () => {
  const [alice, bob] = await pair('min');
  const A = await launchAs(alice);
  const B = await launchAs(bob);
  const main = () =>
    B.app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().startsWith('data:'));
      return w ? { visible: w.isVisible(), minimized: w.isMinimized(), focused: w.isFocused() } : null;
    });
  // Carte flottante : fenêtre séparée, au-dessus de tout, sans script ; on la pilote comme une page.
  const popup = async () => {
    await expect
      .poll(() => B.app.windows().some((p) => p.url().startsWith('data:text/html')), { timeout: 10_000 })
      .toBe(true);
    const found = B.app.windows().find((p) => p.url().startsWith('data:text/html'));
    if (!found) throw new Error('carte d’appel introuvable');
    return found;
  };
  const popupGone = () =>
    expect.poll(() => B.app.windows().filter((p) => p.url().startsWith('data:text/html')).length).toBe(0);
  const call = async () => {
    await A.page.getByTestId('conversation-item').filter({ hasText: bob.fullName }).click();
    await A.page.getByRole('button', { name: 'Appel audio' }).click();
  };
  const hide = (how: 'minimize' | 'hide') =>
    B.app.evaluate(({ BrowserWindow }, h) => {
      const w = BrowserWindow.getAllWindows()[0];
      if (h === 'minimize') w?.minimize();
      else w?.hide();
    }, how);

  // 1. Réduite : la carte apparaît, ça sonne ; « Décrocher » ouvre l'application dans l'appel.
  await hide('minimize');
  await expect.poll(main).toMatchObject({ minimized: true });
  await call();
  let card = await popup();
  await expect(card.locator('body')).toContainText(alice.fullName);
  await expect(card.locator('body')).toContainText('Appel audio entrant');
  expect(
    await B.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().startsWith('data:'))
        ?.isAlwaysOnTop(),
    ),
  ).toBe(true);
  await expect
    .poll(() =>
      B.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) => w.webContents.isCurrentlyAudible()),
      ),
    )
    .toBe(true);
  await expect.poll(main).toMatchObject({ minimized: true });
  await card.screenshot({
    path: 'C:/Users/Administrateur/AppData/Local/Temp/claude/s/571928795080/scratchpad/popup.png',
  });
  await card.getByRole('link', { name: 'Décrocher' }).click();
  await popupGone();
  await expect.poll(main).toMatchObject({ visible: true, minimized: false });
  await expect(B.page.getByTestId('call-view')).toBeVisible();
  await A.page.getByRole('button', { name: 'Raccrocher' }).click();
  await expect(B.page.getByTestId('call-view')).toBeHidden();

  // 2. Rangée dans la zone de notification : « Refuser » refuse sans ouvrir l'application.
  await hide('hide');
  await expect.poll(main).toMatchObject({ visible: false });
  await call();
  card = await popup();
  await card.getByRole('link', { name: 'Refuser' }).click();
  await popupGone();
  await expect(A.page.getByTestId('call-view')).toBeHidden({ timeout: 10_000 });
  await expect.poll(main).toMatchObject({ visible: false });

  // 3. L'appelant raccroche avant la réponse : la carte disparaît d'elle-même.
  await call();
  await popup();
  await A.page.getByRole('button', { name: 'Raccrocher' }).click();
  await popupGone();
});

test('Notifications application en arrière-plan : cartes Mosika-Desk, un clic ouvre la conversation', async () => {
  const [alice, bob] = await pair('ntf');
  const A = await launchAs(alice);
  const B = await launchAs(bob);
  const toasts = () => B.app.windows().filter((p) => p.url().startsWith('data:text/html'));
  const main = () =>
    B.app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.webContents.getURL().startsWith('data:'));
      return w ? { visible: w.isVisible(), minimized: w.isMinimized() } : null;
    });
  const send = async (text: string) => {
    await A.page.getByTestId('conversation-item').filter({ hasText: bob.fullName }).click();
    await A.page.getByPlaceholder(/Écrire un message/).fill(text);
    await A.page.keyboard.press('Enter');
  };

  // Réduite : la carte arrive, au-dessus de tout, et un son est joué.
  await B.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.minimize());
  await send('Coucou, tu es là ?');
  await expect.poll(() => toasts().length, { timeout: 10_000 }).toBe(1);
  const card = toasts()[0];
  if (!card) throw new Error('carte absente');
  await expect(card.locator('body')).toContainText(alice.fullName);
  await expect(card.locator('body')).toContainText('Coucou, tu es là ?');
  await card.screenshot({
    path: 'C:/Users/Administrateur/AppData/Local/Temp/claude/s/571928795080/scratchpad/toast.png',
  });

  // Rangée dans la zone de notification : la suivante arrive aussi (même clé : elle remplace).
  await B.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.hide());
  await send('Deuxième message');
  await expect
    .poll(() =>
      toasts()
        .map((p) => p.url())
        .join(),
    )
    .toContain('Deuxi');
  expect(toasts()).toHaveLength(1);
  await expect(toasts()[0]!.locator('body')).toContainText('(2 nouveaux messages)'); // eslint-disable-line @typescript-eslint/no-non-null-assertion

  // Clic : l'application s'ouvre sur la conversation, la carte disparaît.
  await toasts()[0]!.locator('a.open').click(); // eslint-disable-line @typescript-eslint/no-non-null-assertion
  await expect.poll(() => toasts().length).toBe(0);
  await expect.poll(main).toEqual({ visible: true, minimized: false });
  await expect(B.page.getByText('Deuxième message')).toBeVisible();
});

test('Accueil « En ligne » : contacts et membres de mes groupes seulement, jamais un inconnu', async () => {
  const [alice, bob] = await pair('onl');
  const s = Date.now().toString(36);
  const carol = { username: `c_onl_${s}`, fullName: `Carol onl ${s}` };
  const dan = { username: `d_onl_${s}`, fullName: `Dan onl ${s}` };
  const ids: Record<string, string> = {};
  for (const u of [carol, dan]) {
    const r = await api<{ user: { id: string } }>('POST', '/auth/register', {
      email: `${u.username}@example.com`,
      username: u.username,
      fullName: u.fullName,
      password: PASSWORD,
    });
    ids[u.username] = r.user.id;
  }
  // Carol crée un groupe avec Bob (ils n'ont aucune conversation privée) ; Dan ne connaît personne.
  const carolLogin = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: carol.username,
    password: PASSWORD,
    device: {
      installationId: crypto.randomUUID(),
      name: 'setup',
      platform: 'win32',
      osVersion: '10',
      appVersion: '0.1.0',
    },
  });
  const bobId = (
    await api<{ users: { id: string }[] }>(
      'GET',
      `/users?q=${bob.username}`,
      undefined,
      carolLogin.accessToken,
    )
  ).users[0]?.id;
  await api(
    'POST',
    '/conversations',
    { type: 'GROUP', title: `Projet ${s}`, memberIds: [bobId] },
    carolLogin.accessToken,
  );

  await launchAs(alice);
  await launchAs(carol);
  await launchAs(dan);
  const B = await launchAs(bob);
  await B.page.getByRole('button', { name: 'Accueil' }).click();
  const people = B.page.locator('.dash__people');
  await expect(people).toContainText('Alice');
  await expect(people).toContainText('Carol');
  await expect(people).not.toContainText('Dan');
  await B.page.locator('.dash__panel').filter({ has: people }).screenshot({
    path: 'C:/Users/Administrateur/AppData/Local/Temp/claude/s/571928795080/scratchpad/online.png',
  });
  // Clic sur Carol (membre du groupe, pas de conversation privée) : une conversation privée s'ouvre.
  await people.getByTitle(`Écrire à ${carol.fullName}`).click();
  await expect(B.page.getByRole('heading', { name: carol.fullName })).toBeVisible();
});
