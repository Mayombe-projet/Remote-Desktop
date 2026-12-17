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

  // Raccrocher pendant un enregistrement le finalise aussi.
  await A.page.getByRole('button', { name: 'Enregistrer l’appel' }).click();
  await expect(A.page.getByTestId('recording-indicator')).toBeVisible();
  await A.page.waitForTimeout(2_500);
  await A.page.getByRole('button', { name: 'Raccrocher' }).click();
  await expect.poll(() => readdirSync(recDir).length).toBe(2);
});
