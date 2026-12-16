import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { EXPECTED_BRIDGE } from './bridge';
import { _electron as electron, type ElectronApplication, expect, test } from '@playwright/test';

/**
 * Phase 4.2 dans l'application réelle : profil, appareils en direct, règles du contrôle à distance,
 * révocation de l'appareil depuis un autre poste (retour immédiat à l'écran de connexion).
 */
const appDir = join(__dirname, '..');
const API = process.env['MAIN_VITE_API_URL'] ?? 'http://localhost:3000/api/v1';
const openApps: ElectronApplication[] = [];
const userDataDir = mkdtempSync(join(tmpdir(), 'bureau-e2e-'));
const suffix = Date.now().toString(36);
const account = {
  fullName: 'Bob E2E',
  email: `bob.${suffix}@example.com`,
  username: `bob_${suffix}`,
  password: 'une phrase de passe solide',
};

async function api<T>(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (res.status === 204 ? null : await res.json()) as T };
}

test.beforeAll(async () => {
  const health = await fetch(`${API}/health`).catch(() => null);
  if (!health?.ok)
    throw new Error(`API injoignable sur ${API} : lancez npm run infra:up puis npm run dev:api`);
  const reg = await api('POST', '/auth/register', account);
  expect(reg.status).toBe(201);
});

test.afterAll(async () => {
  // Ferme les fenêtres restées ouvertes (échec en cours de test) avant de supprimer le profil.
  await Promise.all(openApps.map((a) => a.close().catch(() => undefined)));
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('Profil, appareils et révocation à distance', async () => {
  const app = await electron.launch({ args: [appDir, `--user-data-dir=${userDataDir}`] });
  openApps.push(app);
  const page = await app.firstWindow();

  // Connexion, puis connexion temps réel établie.
  await page.getByLabel("E-mail ou nom d'utilisateur").fill(account.username);
  await page.getByLabel('Mot de passe').fill(account.password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await expect(page.getByTestId('realtime-status')).toHaveText('Connecté');

  // Le renderer ne détient aucun jeton.
  const bridge = await page.evaluate(() =>
    Object.keys((globalThis as unknown as { bureau: object }).bureau).sort(),
  );
  expect(bridge).toEqual(EXPECTED_BRIDGE);

  // Profil : nom, message et statut.
  await page.getByRole('button', { name: 'Profil' }).click();
  await page.getByLabel('Nom complet').fill('Bob Martin');
  await page.getByLabel('Message de statut').fill('En réunion jusqu’à 15 h');
  await page.getByRole('combobox', { name: 'Statut de présence' }).click();
  await page.getByRole('option', { name: /^Occupé/ }).click();
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Profil enregistré.' })).toBeVisible();
  await expect(page.getByTestId('current-user')).toContainText('Bob Martin');

  // Appareils : l'appareil courant est en ligne.
  await page.getByRole('button', { name: 'Appareils' }).click();
  const current = page.locator('.card', { hasText: 'Cet appareil' }).first();
  await expect(current).toContainText('en ligne');

  // Contrôle à distance refusé tant que l'e-mail n'est pas vérifié.
  // Simple clic : l'application décoche la case d'elle-même quand le serveur refuse.
  await current.getByLabel('Autoriser les demandes de contrôle à distance').click();
  await expect(page.getByRole('alert')).toContainText('Vérifiez votre adresse e-mail');
  await expect(current.getByLabel('Autoriser les demandes de contrôle à distance')).not.toBeChecked();

  // Renommage.
  await current.getByRole('button', { name: 'Renommer' }).click();
  await page.getByLabel("Nouveau nom de l'appareil").fill('Poste E2E');
  await page.getByRole('button', { name: 'OK' }).click();
  await expect(page.locator('.card', { hasText: 'Cet appareil' }).first()).toContainText('Poste E2E');

  // Depuis un autre poste (via l'API), Bob dissocie cet appareil : l'application est déconnectée en direct.
  const other = await api<{ accessToken: string; deviceId: string }>('POST', '/auth/login', {
    identifier: account.username,
    password: account.password,
    device: {
      installationId: randomUUID(),
      name: 'Autre PC',
      platform: 'win32',
      osVersion: '10',
      appVersion: '0.1.0',
    },
  });
  expect(other.status).toBe(200);
  const devices = await api<{ devices: { id: string; name: string }[] }>(
    'GET',
    '/devices',
    undefined,
    other.body.accessToken,
  );
  const target = devices.body.devices.find((d) => d.name === 'Poste E2E');
  expect(target).toBeDefined();
  const revoke = await api('DELETE', `/devices/${target?.id}`, undefined, other.body.accessToken);
  expect(revoke.status).toBe(204);

  await expect(page.getByRole('heading', { name: 'Connexion' })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('session a expiré ou a été fermée');
  await app.close();
});
