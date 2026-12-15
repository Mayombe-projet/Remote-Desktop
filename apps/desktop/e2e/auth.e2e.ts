import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXPECTED_BRIDGE } from './bridge';
import { _electron as electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';

/**
 * Scénario 1 (critères d'acceptation) dans l'application réelle :
 * inscription → e-mail réel (Mailpit) → vérification → connexion → redémarrage avec session
 * restaurée → déconnexion → redémarrage sans session.
 */
const appDir = join(__dirname, '..');
const MAILPIT = process.env['MAILPIT_URL'] ?? 'http://localhost:8025';
const API = process.env['MAIN_VITE_API_URL'] ?? 'http://localhost:3000/api/v1';

const openApps: ElectronApplication[] = [];
const userDataDir = mkdtempSync(join(tmpdir(), 'bureau-e2e-'));
const suffix = Date.now().toString(36);
const account = {
  fullName: 'Alice E2E',
  email: `alice.${suffix}@example.com`,
  username: `alice_${suffix}`,
  password: 'une phrase de passe solide',
};

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: [appDir, `--user-data-dir=${userDataDir}`] });
  openApps.push(app);
  const page = await app.firstWindow();
  return { app, page };
}

interface MailpitSummary {
  ID: string;
  To: { Address: string }[];
}

async function latestMailText(to: string): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const list = (await (await fetch(`${MAILPIT}/api/v1/messages`)).json()) as { messages: MailpitSummary[] };
    const msg = list.messages.find((m) => m.To.some((t) => t.Address === to));
    if (msg) {
      const full = (await (await fetch(`${MAILPIT}/api/v1/message/${msg.ID}`)).json()) as { Text: string };
      return full.Text;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Aucun e-mail reçu pour ${to}`);
}

test.beforeAll(async () => {
  const res = await fetch(`${API}/health`).catch(() => null);
  if (!res?.ok) throw new Error(`API injoignable sur ${API} : lancez npm run infra:up puis npm run dev:api`);
});

test.afterAll(async () => {
  // Ferme les fenêtres restées ouvertes (échec en cours de test) avant de supprimer le profil.
  await Promise.all(openApps.map((a) => a.close().catch(() => undefined)));
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('Scénario 1 : créer un compte, se connecter et retrouver sa session', async () => {
  // 1. Premier lancement : écran de connexion, puis inscription.
  let { app, page } = await launch();
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await page.getByRole('button', { name: 'Créer un compte' }).click();

  // Validation côté client : mot de passe trop court refusé sans appel serveur.
  await page.getByLabel('Nom complet').fill(account.fullName);
  await page.getByLabel('Adresse e-mail').fill(account.email);
  await page.getByLabel("Nom d'utilisateur").fill(account.username);
  await page.getByLabel('Mot de passe', { exact: true }).fill('court');
  await page.getByLabel('Confirmer le mot de passe').fill('court');
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await expect(page.getByText('12 caractères minimum', { exact: true })).toBeVisible();

  await page.getByLabel('Mot de passe', { exact: true }).fill(account.password);
  await page.getByLabel('Confirmer le mot de passe').fill(account.password);
  await page.getByRole('button', { name: 'Créer mon compte' }).click();
  await expect(page.getByRole('status')).toContainText('Compte créé');

  // 2. E-mail de vérification réellement envoyé via SMTP, lien ouvert.
  const mail = await latestMailText(account.email);
  const link = /https?:\/\/\S+verify-email\?token=\S+/.exec(mail)?.[0];
  expect(link).toBeDefined();
  const verifyPage = await (await fetch(link as string)).text();
  expect(verifyPage).toContain('Adresse confirmée');

  // 3. Mauvais mot de passe, puis connexion.
  await page.getByLabel("E-mail ou nom d'utilisateur").fill(account.username);
  await page.getByLabel('Mot de passe').fill('mauvais mot de passe');
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByRole('alert')).toHaveText('Identifiants invalides');

  await page.getByLabel('Mot de passe').fill(account.password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByTestId('current-user')).toContainText(account.fullName);
  await expect(page.getByTestId('current-user')).not.toContainText('E-mail non vérifié');

  // Le renderer n'a accès ni à Node ni au refresh token.
  const exposed = await page.evaluate(() => ({
    require: typeof (globalThis as { require?: unknown }).require,
    process: typeof (globalThis as { process?: unknown }).process,
    bridge: Object.keys((globalThis as unknown as { bureau: object }).bureau).sort(),
  }));
  expect(exposed).toEqual({
    require: 'undefined',
    process: 'undefined',
    bridge: EXPECTED_BRIDGE,
  });
  await app.close();

  // Le refresh token n'est pas stocké en clair.
  const stored = readFileSync(join(userDataDir, 'session.bin'));
  expect(stored.length).toBeGreaterThan(0);
  expect(stored.toString('utf8')).not.toMatch(/^[A-Za-z0-9_-]{43}$/);

  // 4. Redémarrage : la session est retrouvée sans ressaisir le mot de passe.
  ({ app, page } = await launch());
  await expect(page.getByTestId('current-user')).toContainText(account.fullName);

  // 5. Déconnexion, puis redémarrage : retour à l'écran de connexion.
  await page.getByRole('button', { name: 'Se déconnecter' }).click();
  // Fenêtre de confirmation : Annuler ne déconnecte pas, le second clic confirme.
  const confirm = page.getByRole('dialog', { name: 'Se déconnecter ?' });
  await confirm.getByRole('button', { name: 'Annuler' }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByTestId('current-user')).toBeVisible();
  await page.getByRole('button', { name: 'Se déconnecter' }).click();
  await confirm.getByRole('button', { name: 'Se déconnecter' }).click();
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await app.close();

  ({ app, page } = await launch());
  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await app.close();
});
