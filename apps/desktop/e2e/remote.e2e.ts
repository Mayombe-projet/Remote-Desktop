import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  answerConsent,
  closeAll,
  consentMessages,
  indicatorPage,
  isPlaying,
  launchAs,
  type MediaEl,
  pair,
  recorded,
  required,
  requireServices,
  tempDir,
} from './support';

/**
 * Scénario 7 (critères d'acceptation) avec deux applications réelles, PeerServer réel et écran
 * diffusé par Chromium :
 *  - le contrôleur demande, le propriétaire accepte dans la boîte de dialogue native (remplacée ici
 *    par une réponse programmée, la seule partie simulée avec le pilote d'entrées) ;
 *  - l'écran est reçu, souris et clavier sont transmis, validés puis exécutés par le pilote ;
 *  - indicateur permanent, arrêt depuis l'indicateur ;
 *  - vue seule : aucune entrée exécutée ; refus ; historique.
 *
 * Le pilote natif est remplacé par `BUREAU_INPUT_DRIVER=record:<fichier>` : les actions qui
 * auraient été exécutées sont écrites dans un fichier au lieu de piloter la machine de test.
 */
test.beforeAll(requireServices);
test.afterAll(closeAll);

test('Scénario 7 : demande, consentement, contrôle, indicateur, vue seule, refus, historique', async () => {
  test.setTimeout(150_000);
  const [alice, bob] = await pair('remote');
  const record = join(tempDir('bureau-input-'), 'input.jsonl');
  const A = await launchAs(alice, { BUREAU_INPUT_DRIVER: `record:${record}` });
  const B = await launchAs(bob);

  // Alice autorise les demandes de contrôle, depuis son appareil (seul endroit où c'est possible).
  await A.page.getByRole('button', { name: /Appareils/ }).click();
  const mine = A.page.locator('li').filter({ hasText: 'Cet appareil' });
  // Case contrôlée : l'état affiché suit la réponse du serveur.
  await mine.getByLabel('Autoriser les demandes de contrôle à distance').click();
  await expect(mine.getByLabel('Autoriser les demandes de contrôle à distance')).toBeChecked();
  // … et seulement de la part de Bob, ajouté à ses personnes de confiance.
  const trusted = A.page.getByTestId('trusted-people');
  await trusted.getByRole('button', { name: 'Ajouter une personne' }).click();
  await trusted.getByRole('button', { name: `Faire confiance à ${bob.fullName}` }).click();
  await expect(trusted.getByRole('list', { name: 'Personnes de confiance' })).toContainText(bob.fullName);

  // ── 1. Vue et contrôle ──
  await answerConsent(A.app, 2);
  await B.page.getByRole('button', { name: /Bureau distant/ }).click();
  const device = B.page.getByTestId('remote-device-item').filter({ hasText: alice.fullName });
  await expect(device).toContainText('En ligne');
  await device.getByTestId('remote-request').click();

  // Le consentement a bien été demandé sur l'ordinateur d'Alice, avec le nom du demandeur.
  await expect.poll(() => consentMessages(A.app)).toHaveLength(1);
  expect((await consentMessages(A.app))[0]).toContain(bob.fullName);
  expect((await consentMessages(A.app))[0]).toContain('Refuser / Autoriser la vue seulement');

  // Indicateurs côté Alice : bandeau dans l'application + fenêtre toujours au premier plan.
  await expect(A.page.getByTestId('remote-host-banner')).toContainText(bob.fullName);
  await expect.poll(async () => Boolean(await indicatorPage(A.app)), { timeout: 15_000 }).toBe(true);
  const indicator = required(await indicatorPage(A.app), 'Fenêtre indicateur');
  await expect(indicator.locator('#who')).toContainText(`${bob.fullName} contrôle cet ordinateur`);
  expect(
    await A.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((w) => w.isAlwaysOnTop() && w.getTitle().includes('Contrôle')),
    ),
  ).toBe(true);

  // Bob reçoit l'écran d'Alice.
  const viewer = B.page.getByTestId('remote-viewer');
  await expect(viewer).toBeVisible({ timeout: 20_000 });
  const video = B.page.getByTestId('remote-screen-video');
  await expect.poll(() => isPlaying(video), { timeout: 20_000 }).toBe(true);
  await expect(B.page.getByTestId('remote-status')).toHaveText('Connecté', { timeout: 15_000 });
  await expect(viewer).toContainText('Vue et contrôle');

  // Souris et clavier : transmis, validés par l'hôte, puis exécutés (enregistrés) dans l'ordre.
  const box = required(await video.boundingBox(), 'Visionneuse');
  await B.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await B.page.mouse.down();
  await B.page.mouse.up();
  await B.page.keyboard.press('a');
  await expect
    .poll(() => recorded(record).map((a) => a.kind), { timeout: 10_000 })
    .toEqual(expect.arrayContaining(['move', 'button', 'key']));
  const actions = recorded(record);
  expect(actions.filter((a) => a.kind === 'button').map((a) => a.down)).toEqual([true, false]);
  expect(actions.filter((a) => a.kind === 'key')).toEqual([
    expect.objectContaining({ key: 'a', down: true }),
    expect.objectContaining({ key: 'a', down: false }),
  ]);
  const move = required(
    actions.find((a) => a.kind === 'move'),
    'Déplacement',
  );
  expect(move['x']).toBeGreaterThan(0);
  expect(move['y']).toBeGreaterThan(0);

  // Arrêt immédiat depuis l'indicateur.
  await indicator.getByRole('button', { name: 'Arrêter' }).click();
  await expect(viewer).toBeHidden({ timeout: 10_000 });
  await expect(B.page.getByTestId('remote-notice')).toHaveText('Le propriétaire a arrêté la session.');
  await expect(A.page.getByTestId('remote-host-banner')).toBeHidden();
  await expect.poll(async () => Boolean(await indicatorPage(A.app))).toBe(false);
  const afterStop = recorded(record).length;

  // ── 2. Vue seulement : l'écran est visible, aucune entrée n'est exécutée ──
  await answerConsent(A.app, 1);
  await device.getByTestId('remote-request').click();
  await expect(viewer).toBeVisible({ timeout: 20_000 });
  await expect(viewer).toContainText('Vue seulement');
  await expect.poll(() => isPlaying(video), { timeout: 20_000 }).toBe(true);
  await expect(A.page.getByTestId('remote-host-banner')).toContainText('(vue seulement)');
  const box2 = required(await video.boundingBox(), 'Visionneuse');
  await B.page.mouse.move(box2.x + 20, box2.y + 20);
  await B.page.mouse.down();
  await B.page.mouse.up();
  await B.page.keyboard.press('b');
  await new Promise((r) => setTimeout(r, 1_000));
  expect(recorded(record)).toHaveLength(afterStop);

  // Fin par le contrôleur.
  await B.page.getByTestId('remote-disconnect').click();
  await expect(viewer).toBeHidden();
  await expect(A.page.getByTestId('remote-host-banner')).toBeHidden({ timeout: 10_000 });
  await expect.poll(async () => Boolean(await indicatorPage(A.app))).toBe(false);

  // ── 3. Refus ──
  await answerConsent(A.app, 0);
  await device.getByTestId('remote-request').click();
  await expect(B.page.getByTestId('remote-notice')).toHaveText('Le propriétaire a refusé la demande.');
  await expect(viewer).toBeHidden();
  await expect(A.page.getByTestId('remote-host-banner')).toBeHidden();
  expect(await consentMessages(A.app)).toHaveLength(3);

  // ── Historique des deux côtés ──
  await expect(B.page.getByTestId('remote-history-item')).toHaveCount(3);
  await expect(B.page.getByTestId('remote-history-item').first()).toContainText('Refusée');
  await A.page.getByRole('button', { name: /Bureau distant/ }).click();
  await expect(A.page.getByTestId('remote-history-item')).toHaveCount(3);
  await expect(A.page.getByTestId('remote-history-item').nth(2)).toContainText('vue et contrôle');

  // Filtres puis suppression : Bob retire la demande refusée de SON historique ; Alice garde la sienne.
  await B.page.getByRole('radio', { name: 'Refusées ou expirées' }).click();
  await expect(B.page.getByTestId('remote-history-item')).toHaveCount(1);
  await B.page.getByRole('radio', { name: 'Reçues' }).click();
  await expect(B.page.getByText('Aucune session ne correspond à ces filtres.')).toBeVisible();
  await B.page.getByRole('button', { name: 'Effacer les filtres' }).click();
  await expect(B.page.getByTestId('remote-history-item')).toHaveCount(3);
  const refused = B.page.getByTestId('remote-history-item').first();
  await refused.hover();
  await refused.getByRole('button', { name: /Retirer .* de l’historique/ }).click();
  await expect(B.page.getByTestId('remote-history-item')).toHaveCount(2);
  await B.page.getByRole('button', { name: 'Tout effacer' }).click();
  await B.page.getByRole('dialog').getByRole('button', { name: 'Tout effacer' }).click();
  await expect(B.page.getByText('Aucune session pour l’instant.')).toBeVisible();
  await A.page.getByRole('button', { name: /Appareils/ }).click();
  await A.page.getByRole('button', { name: /Bureau distant/ }).click();
  await expect(A.page.getByTestId('remote-history-item')).toHaveCount(3);
});

/**
 * Pilote natif RÉEL (libnut), en option : `BUREAU_E2E_NATIVE_INPUT=1`. Déplace le vrai curseur vers
 * le centre de l'écran principal, vérifie sa position, puis le remet où il était. Aucun clic, aucune
 * touche : sans risque pour la machine de test.
 */
test('Pilote natif : déplacement réel du curseur puis remise en place', async () => {
  test.skip(process.env['BUREAU_E2E_NATIVE_INPUT'] !== '1', 'activer avec BUREAU_E2E_NATIVE_INPUT=1');
  test.setTimeout(90_000);
  const [alice, bob] = await pair('native');
  const A = await launchAs(alice); // pas de BUREAU_INPUT_DRIVER : pilote natif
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

  // Contrôleur et ordinateur contrôlé sont ici la même machine : la fenêtre de Bob ignore la vraie
  // souris du système (sinon le curseur déplacé au-dessus de la visionneuse produirait de nouveaux
  // déplacements, en boucle). Les événements de Playwright lui parviennent toujours.
  await B.app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) w.setIgnoreMouseEvents(true);
  });

  const cursor = () => A.app.evaluate(({ screen }) => screen.getCursorScreenPoint());
  const bounds = await A.app.evaluate(({ screen }) => screen.getPrimaryDisplay().bounds);
  const original = await cursor();

  /** Survole, dans la visionneuse, le point normalisé (nx, ny) de l'écran distant. */
  const hover = async (nx: number, ny: number) => {
    const box = required(await video.boundingBox(), 'Visionneuse');
    const { w, h } = await video.evaluate((v) => ({
      w: (v as unknown as MediaEl).videoWidth,
      h: (v as unknown as { videoHeight: number }).videoHeight,
    }));
    const scale = Math.min(box.width / w, box.height / h);
    const left = box.x + (box.width - w * scale) / 2;
    const top = box.y + (box.height - h * scale) / 2;
    await B.page.mouse.move(left + nx * w * scale, top + ny * h * scale);
  };

  try {
    await hover(0.5, 0.5);
    await expect
      .poll(async () => {
        const p = await cursor();
        return Math.abs(p.x - (bounds.x + bounds.width / 2)) + Math.abs(p.y - (bounds.y + bounds.height / 2));
      })
      .toBeLessThan(6);
  } finally {
    // Remise en place du curseur, même en cas d'échec.
    await hover(
      Math.min(1, Math.max(0, (original.x - bounds.x) / (bounds.width - 1))),
      Math.min(1, Math.max(0, (original.y - bounds.y) / (bounds.height - 1))),
    );
    await B.page.getByTestId('remote-disconnect').click();
  }
  await expect
    .poll(async () => {
      const p = await cursor();
      return Math.abs(p.x - original.x) + Math.abs(p.y - original.y);
    })
    .toBeLessThan(6);
});
