import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { NetRelay } from './net-relay';
import {
  answerConsent,
  api,
  closeAll,
  indicatorPage,
  isPlaying,
  launchAs,
  pair,
  PASSWORD,
  recorded,
  required,
  requireServices,
  tempDir,
} from './support';

/**
 * Scénario 8 (critères d'acceptation) : « Les connexions interrompues peuvent être rétablies
 * proprement, sans dupliquer les messages ni autoriser des sessions obsolètes. »
 *
 * Coupures RÉELLES : une des deux applications passe par un relais TCP (`NetRelay`) que le test coupe,
 * rend sourd (réponses perdues) ou rétablit. L'application suit son propre chemin de reconnexion.
 */
const relays: NetRelay[] = [];

async function throughRelay(): Promise<{ relay: NetRelay; env: Record<string, string> }> {
  const relay = new NetRelay(
    Number(new URL(process.env['MAIN_VITE_API_URL'] ?? 'http://localhost:3000').port || 3000),
  );
  relays.push(relay);
  const port = await relay.start();
  return { relay, env: { BUREAU_API_URL: `http://127.0.0.1:${port}/api/v1` } };
}

const status = (page: Page) => page.getByTestId('realtime-status');
const bubble = (page: Page, text: string) => page.getByTestId('message').filter({ hasText: text });

async function say(page: Page, text: string): Promise<void> {
  await page.getByLabel('Message', { exact: true }).fill(text);
  await page.keyboard.press('Enter');
}

test.beforeAll(requireServices);
test.afterAll(async () => {
  await closeAll();
  await Promise.all(relays.map((r) => r.close()));
});

test('Scénario 8 : coupure, rattrapage et renvoi sans doublon (y compris réponse perdue)', async () => {
  test.setTimeout(150_000);
  const [alice, bob] = await pair('resil');
  const { relay, env } = await throughRelay();
  const A = await launchAs(alice);
  const B = await launchAs(bob, env);
  await A.page.getByTestId('conversation-item').filter({ hasText: bob.fullName }).click();
  await B.page.getByTestId('conversation-item').filter({ hasText: alice.fullName }).click();

  await say(A.page, 'avant la coupure');
  await expect(bubble(B.page, 'avant la coupure')).toBeVisible();

  // ── Le réseau de Bob tombe ──
  relay.cut();
  await expect(status(B.page)).toHaveText('Hors connexion');
  await say(A.page, 'manqué 1');
  await say(A.page, 'manqué 2');
  await expect(bubble(A.page, 'manqué 2')).toBeVisible();
  // Bob écrit quand même : le message reste en attente, en échec.
  await say(B.page, 'écrit hors connexion');
  await expect(
    B.page.getByTestId('pending-message').filter({ hasText: 'écrit hors connexion' }),
  ).toBeVisible();
  await expect(bubble(A.page, 'écrit hors connexion')).toHaveCount(0);

  // ── Le réseau revient : reconnexion, rattrapage, renvoi ──
  relay.restore();
  await expect(status(B.page)).toHaveText('Connecté', { timeout: 30_000 });
  await expect(bubble(B.page, 'manqué 1')).toHaveCount(1);
  await expect(bubble(B.page, 'manqué 2')).toHaveCount(1);
  await expect(bubble(A.page, 'écrit hors connexion')).toHaveCount(1);
  await expect(bubble(B.page, 'écrit hors connexion')).toHaveCount(1);
  await expect(B.page.getByTestId('pending-message')).toHaveCount(0);

  // ── Réponse perdue : le serveur enregistre le message, Bob ne reçoit jamais la confirmation ──
  relay.deafen();
  await say(B.page, 'réponse perdue');
  await expect(bubble(A.page, 'réponse perdue')).toHaveCount(1); // bien enregistré et diffusé
  await expect(B.page.getByTestId('pending-message').filter({ hasText: 'réponse perdue' })).toBeVisible();
  relay.cut();
  relay.restore();
  await expect(status(B.page)).toHaveText('Connecté', { timeout: 30_000 });
  // Renvoi avec le même identifiant client : aucun doublon, nulle part.
  await expect(B.page.getByTestId('pending-message')).toHaveCount(0, { timeout: 15_000 });
  await expect(bubble(B.page, 'réponse perdue')).toHaveCount(1);
  await new Promise((r) => setTimeout(r, 1_000));
  await expect(bubble(A.page, 'réponse perdue')).toHaveCount(1);

  // Vérification en base, via l'API : chaque message exactement une fois.
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: alice.username,
    password: PASSWORD,
    device: {
      installationId: crypto.randomUUID(),
      name: 'check',
      platform: 'win32',
      osVersion: '10',
      appVersion: '0.1.0',
    },
  });
  const convs = await api<{ conversations: { id: string }[] }>(
    'GET',
    '/conversations',
    undefined,
    login.accessToken,
  );
  const page = await api<{ messages: { body: string | null }[] }>(
    'GET',
    `/conversations/${required(convs.conversations[0], 'Conversation').id}/messages`,
    undefined,
    login.accessToken,
  );
  expect(page.messages.map((m) => m.body)).toEqual([
    'avant la coupure',
    'manqué 1',
    'manqué 2',
    'écrit hors connexion',
    'réponse perdue',
  ]);
});

test('Scénario 8 : une session fermée pendant la coupure n’est pas rétablie', async () => {
  test.setTimeout(90_000);
  const [, bob] = await pair('stale');
  const { relay, env } = await throughRelay();
  const B = await launchAs(bob, env);

  relay.cut();
  await expect(status(B.page)).toHaveText('Hors connexion');

  // Depuis un autre appareil, Bob ferme toutes ses autres sessions (dont celle de cette application).
  const other = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: bob.username,
    password: PASSWORD,
    device: {
      installationId: crypto.randomUUID(),
      name: 'Téléphone',
      platform: 'android',
      osVersion: '15',
      appVersion: '0.1.0',
    },
  });
  const list = await api<{ sessions: { id: string; current: boolean }[] }>(
    'GET',
    '/auth/sessions',
    undefined,
    other.accessToken,
  );
  for (const s of list.sessions.filter((x) => !x.current))
    await api('DELETE', `/auth/sessions/${s.id}`, undefined, other.accessToken);

  // Retour du réseau : la reconnexion est refusée et l'application revient à l'écran de connexion.
  relay.restore();
  await expect(B.page.getByText('Votre session a expiré ou a été fermée')).toBeVisible({ timeout: 30_000 });
  await expect(B.page.getByRole('button', { name: 'Se connecter' })).toBeVisible();
  await expect(status(B.page)).toHaveCount(0);
});

test('Scénario 8 : l’ordinateur contrôlé qui perd le serveur arrête seul le contrôle à distance', async () => {
  test.setTimeout(120_000);
  const [alice, bob] = await pair('rfail');
  const { relay, env } = await throughRelay();
  const record = join(tempDir('bureau-input-'), 'input.jsonl');
  const A = await launchAs(alice, { ...env, BUREAU_INPUT_DRIVER: `record:${record}` });
  const B = await launchAs(bob);

  await A.page.getByRole('button', { name: /Appareils/ }).click();
  const mine = A.page.locator('li').filter({ hasText: 'Cet appareil' });
  await mine.getByLabel('Autoriser les demandes de contrôle à distance').click();
  await expect(mine.getByLabel('Autoriser les demandes de contrôle à distance')).toBeChecked();
  await answerConsent(A.app, 2);
  await B.page.getByRole('button', { name: /Bureau distant/ }).click();
  await B.page
    .getByTestId('remote-device-item')
    .filter({ hasText: alice.fullName })
    .getByTestId('remote-request')
    .click();
  const video = B.page.getByTestId('remote-screen-video');
  await expect.poll(() => isPlaying(video), { timeout: 20_000 }).toBe(true);
  await expect(B.page.getByTestId('remote-status')).toHaveText('Connecté', { timeout: 15_000 });
  const box = required(await video.boundingBox(), 'Visionneuse');
  const wiggle = async (i: number) =>
    B.page.mouse.move(box.x + box.width * (0.3 + (i % 5) * 0.1), box.y + box.height / 2);

  await wiggle(0);
  await expect.poll(() => recorded(record).length).toBeGreaterThan(0);

  // ── L'ordinateur d'Alice perd le serveur ; le canal WebRTC direct, lui, tient ──
  relay.cut();
  await expect(status(A.page)).toHaveText('Hors connexion');
  const atCut = recorded(record).length;
  for (let i = 1; i <= 5; i++) {
    await wiggle(i);
    await new Promise((r) => setTimeout(r, 200));
  }
  // Pendant le délai de grâce, les commandes passent encore (c'est précisément le risque couvert).
  await expect.poll(() => recorded(record).length).toBeGreaterThan(atCut);

  // Sans nouvelles du serveur, Alice arrête seule — elle ne peut pas recevoir l'ordre du serveur.
  await expect(A.page.getByTestId('remote-host-banner')).toBeHidden({ timeout: 25_000 });
  await expect.poll(async () => Boolean(await indicatorPage(A.app))).toBe(false);
  await expect(B.page.getByTestId('remote-viewer')).toBeHidden({ timeout: 15_000 });
  await expect(B.page.getByTestId('remote-notice')).toHaveText('L’ordinateur s’est déconnecté.');
  const afterStop = recorded(record).length;
  await new Promise((r) => setTimeout(r, 1_500));
  expect(recorded(record)).toHaveLength(afterStop);

  // Le réseau revient : rien ne redémarre.
  relay.restore();
  await expect(status(A.page)).toHaveText('Connecté', { timeout: 30_000 });
  await expect(A.page.getByTestId('remote-host-banner')).toBeHidden();
  expect(recorded(record)).toHaveLength(afterStop);
});
