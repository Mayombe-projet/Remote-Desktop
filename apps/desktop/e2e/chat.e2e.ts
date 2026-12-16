import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';

/**
 * Scénarios 2 et 3 (critères d'acceptation) avec DEUX applications Electron réelles ouvertes en même
 * temps (un profil chacune) : conversation privée en temps réel, saisie en cours, accusés, réactions,
 * puis groupe à trois.
 */
const appDir = join(__dirname, '..');
const API = process.env['MAIN_VITE_API_URL'] ?? 'http://localhost:3000/api/v1';
const PASSWORD = 'une phrase de passe solide';
const suffix = Date.now().toString(36);
const openApps: ElectronApplication[] = [];
const dirs: string[] = [];

interface Account {
  username: string;
  fullName: string;
  id?: string;
}
const alice: Account = { username: `alice_${suffix}`, fullName: `Alice ${suffix}` };
const bob: Account = { username: `bob_${suffix}`, fullName: `Bob ${suffix}` };
const carol: Account = { username: `carol_${suffix}`, fullName: `Carol ${suffix}` };

async function api<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}`);
  return (res.status === 204 ? null : await res.json()) as T;
}

async function launchAs(account: Account): Promise<{ app: ElectronApplication; page: Page }> {
  const dir = mkdtempSync(join(tmpdir(), 'bureau-e2e-'));
  dirs.push(dir);
  const app = await electron.launch({ args: [appDir, `--user-data-dir=${dir}`] });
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

/** Choisit une personne dans les résultats de recherche (et non dans la liste des conversations). */
async function pickResult(page: Page, account: Account) {
  await page
    .getByRole('list', { name: 'Résultats de la recherche' })
    .getByRole('button', { name: new RegExp(account.fullName) })
    .click();
}

/** Met la fenêtre au premier plan : les accusés de lecture ne partent que si la fenêtre a le focus. */
async function focus(app: ElectronApplication, page: Page) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.focus());
  await page.bringToFront();
}

test.beforeAll(async () => {
  const health = await fetch(`${API}/health`).catch(() => null);
  if (!health?.ok) throw new Error(`API injoignable sur ${API} : lancez npm run start:e2e -w @bureau/api`);
  for (const a of [alice, bob, carol]) {
    const r = await api<{ user: { id: string } }>('POST', '/auth/register', {
      email: `${a.username}@example.com`,
      username: a.username,
      fullName: a.fullName,
      password: PASSWORD,
    });
    a.id = r.user.id;
  }
});

test.afterAll(async () => {
  await Promise.all(openApps.map((a) => a.close().catch(() => undefined)));
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('Scénarios 2 et 3 : messagerie privée et de groupe en temps réel', async () => {
  const A = await launchAs(alice);
  const B = await launchAs(bob);

  // ── Scénario 2 : Alice ouvre une conversation privée avec Bob ──
  await focus(A.app, A.page);
  await A.page.getByRole('button', { name: 'Nouvelle conversation' }).click();
  await A.page.getByLabel('Avec qui ?').fill(bob.username);
  await pickResult(A.page, bob);
  await expect(A.page.getByRole('heading', { name: bob.fullName })).toBeVisible();

  await A.page.getByLabel('Message', { exact: true }).fill('Bonjour Bob !');
  await A.page.keyboard.press('Enter');
  await expect(A.page.getByTestId('message').filter({ hasText: 'Bonjour Bob !' })).toBeVisible();

  // Bob reçoit en direct : conversation et compteur de non-lus, sans recharger.
  const bobItem = B.page.getByTestId('conversation-item').filter({ hasText: alice.fullName });
  await expect(bobItem.getByTestId('unread-count')).toHaveText('1');
  // Accusé de réception automatique (application de Bob ouverte, conversation fermée).
  await expect(A.page.getByTestId('message-status').last()).toContainText('Reçu');

  // Bob ouvre la conversation (fenêtre au premier plan) : message lu.
  await focus(B.app, B.page);
  await bobItem.click();
  await expect(B.page.getByTestId('message').filter({ hasText: 'Bonjour Bob !' })).toBeVisible();
  await expect(bobItem.getByTestId('unread-count')).toHaveCount(0);
  await expect(A.page.getByTestId('message-status').last()).toContainText('Lu');

  // Saisie en cours visible chez Alice.
  await B.page.getByLabel('Message', { exact: true }).pressSequentially('Salut', { delay: 30 });
  await expect(A.page.getByTestId('typing-indicator')).toContainText(`${bob.fullName} est en train d'écrire`);
  await B.page.getByLabel('Message', { exact: true }).fill('Salut Alice, bien reçu.');
  await B.page.keyboard.press('Enter');
  await expect(A.page.getByTestId('message').filter({ hasText: 'Salut Alice, bien reçu.' })).toBeVisible();
  await expect(A.page.getByTestId('typing-indicator')).toHaveText('');

  // Réaction de Bob visible chez Alice.
  const bobSide = B.page.getByTestId('message').filter({ hasText: 'Bonjour Bob !' });
  await bobSide.hover();
  await bobSide.getByRole('button', { name: 'Réagir' }).click();
  await B.page
    .getByRole('group', { name: 'Choisir une réaction' })
    .getByRole('button', { name: '👍' })
    .click();
  await expect(
    A.page.getByTestId('message').filter({ hasText: 'Bonjour Bob !' }).getByRole('button', { name: '👍 1' }),
  ).toBeVisible();

  // ── Scénario 3 : Alice crée un groupe avec Bob et Carol ──
  await focus(A.app, A.page);
  await A.page.getByRole('button', { name: 'Nouvelle conversation' }).click();
  await A.page.getByRole('tab', { name: 'Groupe' }).click();
  await A.page.getByLabel('Titre du groupe').fill('Équipe projet');
  for (const m of [bob, carol]) {
    await A.page.getByLabel('Ajouter des membres').fill(m.username);
    await pickResult(A.page, m);
  }
  await A.page.getByRole('button', { name: 'Créer le groupe' }).click();
  await expect(A.page.getByRole('heading', { name: 'Équipe projet' })).toBeVisible();
  await expect(A.page.getByText('3 membres')).toBeVisible();

  await A.page.getByLabel('Message', { exact: true }).fill('Réunion demain à 10 h');
  await A.page.keyboard.press('Enter');

  // Bob voit le groupe apparaître et le message arriver.
  const group = B.page.getByTestId('conversation-item').filter({ hasText: 'Équipe projet' });
  await expect(group.getByTestId('unread-count')).toHaveText('1');
  await focus(B.app, B.page);
  await group.click();
  await expect(B.page.getByTestId('message').filter({ hasText: 'Réunion demain à 10 h' })).toBeVisible();
  await B.page.getByLabel('Message', { exact: true }).fill('Je serai là.');
  await B.page.keyboard.press('Enter');
  await expect(A.page.getByTestId('message').filter({ hasText: 'Je serai là.' })).toBeVisible();

  // Carol (3e membre, via l'API) a bien accès aux deux messages du groupe.
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: carol.username,
    password: PASSWORD,
    device: {
      installationId: crypto.randomUUID(),
      name: 'Carol PC',
      platform: 'win32',
      osVersion: '10',
      appVersion: '0.1.0',
    },
  });
  const list = await api<{ conversations: { id: string; title: string }[] }>(
    'GET',
    '/conversations',
    undefined,
    login.accessToken,
  );
  const groupId = list.conversations.find((c) => c.title === 'Équipe projet')?.id;
  expect(groupId).toBeDefined();
  const history = await api<{ messages: { body: string }[] }>(
    'GET',
    `/conversations/${groupId}/messages`,
    undefined,
    login.accessToken,
  );
  expect(history.messages.map((m) => m.body)).toEqual(['Réunion demain à 10 h', 'Je serai là.']);
});
