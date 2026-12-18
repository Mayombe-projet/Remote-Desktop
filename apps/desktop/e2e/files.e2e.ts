import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';

/**
 * Scénario 4 (critères d'acceptation) : un utilisateur envoie un fichier à un autre, qui le télécharge
 * avec les droits appropriés. Deux applications Electron réelles, stockage MinIO réel.
 * Les boîtes de dialogue natives sont remplacées dans le processus principal par des réponses fixes.
 */
const appDir = join(__dirname, '..');
const API = process.env['MAIN_VITE_API_URL'] ?? 'http://localhost:3000/api/v1';
const PASSWORD = 'une phrase de passe solide';
const suffix = Date.now().toString(36);
const openApps: ElectronApplication[] = [];
const dirs: string[] = [];
const work = mkdtempSync(join(tmpdir(), 'bureau-files-'));
dirs.push(work);

interface Account {
  username: string;
  fullName: string;
}
const alice: Account = { username: `alice_${suffix}`, fullName: `Alice ${suffix}` };
const bob: Account = { username: `bob_${suffix}`, fullName: `Bob ${suffix}` };

const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n% scénario 4\n'), randomBytes(300 * 1024)]);
const FAKE_PDF = Buffer.concat([Buffer.from('MZ'), randomBytes(2048)]);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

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

/** Simule le choix de l'utilisateur dans la boîte de dialogue « Ouvrir ». */
async function nextOpenDialogReturns(app: ElectronApplication, path: string) {
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [p],
    })) as typeof dialog.showOpenDialog;
  }, path);
}

/** Simule le choix de l'utilisateur dans la boîte de dialogue « Enregistrer sous ». */
async function nextSaveDialogReturns(app: ElectronApplication, path: string) {
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as typeof dialog.showSaveDialog;
  }, path);
}

test.beforeAll(async () => {
  const health = await fetch(`${API}/health/ready`).catch(() => null);
  if (!health?.ok)
    throw new Error(
      `API ou stockage indisponible sur ${API} : npm run infra:up puis npm run start:e2e -w @bureau/api`,
    );
  for (const a of [alice, bob]) {
    const res = await fetch(`${API}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: `${a.username}@example.com`,
        username: a.username,
        fullName: a.fullName,
        password: PASSWORD,
      }),
    });
    expect(res.status).toBe(201);
  }
});

test.afterAll(async () => {
  await Promise.all(openApps.map((a) => a.close().catch(() => undefined)));
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('Scénario 4 : envoyer un fichier à un autre utilisateur et le télécharger', async () => {
  const A = await launchAs(alice);
  const B = await launchAs(bob);

  // Alice ouvre une conversation avec Bob.
  await A.page.getByRole('button', { name: 'Nouvelle conversation' }).click();
  await A.page.getByLabel('Avec qui ?').fill(bob.username);
  await A.page
    .getByRole('list', { name: 'Résultats de la recherche' })
    .getByRole('button', { name: new RegExp(bob.fullName) })
    .click();
  await expect(A.page.getByRole('heading', { name: bob.fullName })).toBeVisible();

  // Un exécutable déguisé en PDF est refusé par le contrôle du contenu.
  const fake = join(work, 'facture.pdf');
  writeFileSync(fake, FAKE_PDF);
  await nextOpenDialogReturns(A.app, fake);
  await A.page.getByRole('button', { name: 'Joindre' }).click();
  await expect(A.page.getByRole('alert')).toContainText('Fichier refusé');
  await expect(A.page.getByTestId('attachment')).toHaveCount(0);

  // Alice joint un vrai document.
  const source = join(work, 'Compte rendu.pdf');
  writeFileSync(source, PDF);
  await nextOpenDialogReturns(A.app, source);
  await A.page.getByRole('button', { name: 'Joindre' }).click();
  await expect(A.page.getByTestId('attachment').filter({ hasText: 'Compte rendu.pdf' })).toBeVisible();

  // Bob reçoit le message avec la pièce jointe, en temps réel.
  const conv = B.page.getByTestId('conversation-item').filter({ hasText: alice.fullName });
  await expect(conv).toContainText('📎 Compte rendu.pdf');
  await conv.click();
  const attachment = B.page.getByTestId('attachment').filter({ hasText: 'Compte rendu.pdf' });
  await expect(attachment).toContainText('300');

  // Bob télécharge : contenu identique octet pour octet.
  const target = join(work, 'telecharge.pdf');
  await nextSaveDialogReturns(B.app, target);
  await attachment.getByRole('button', { name: 'Télécharger' }).click();
  await expect
    .poll(() => existsSync(target) && sha(readFileSync(target)) === sha(PDF), { timeout: 15_000 })
    .toBe(true);

  // Le fichier apparaît dans « Partagés avec moi » chez Bob, et dans « Mes fichiers » chez Alice.
  await B.page.getByRole('button', { name: 'Fichiers' }).click();
  await B.page.getByRole('tab', { name: 'Partagés avec moi' }).click();
  await expect(B.page.getByTestId('file-row').filter({ hasText: 'Compte rendu.pdf' })).toContainText(
    alice.fullName,
  );
  await A.page.getByRole('button', { name: 'Fichiers' }).click();
  await expect(A.page.getByTestId('file-row').filter({ hasText: 'Compte rendu.pdf' })).toBeVisible();
  await expect(A.page.getByTestId('file-row').filter({ hasText: 'facture.pdf' })).toHaveCount(0);

  // Partage direct : Bob doit d'abord être une personne de confiance pour les fichiers d'Alice.
  await B.page.getByRole('button', { name: 'Accueil' }).click();
  const fileName = 'Compte rendu.pdf';
  await A.page
    .getByTestId('file-row')
    .filter({ hasText: fileName })
    .getByRole('button', { name: 'Partager' })
    .click();
  const panel = A.page.getByTestId('share-panel');
  await expect(panel).toContainText('Aucun lien public');
  await expect(panel).toContainText('Vous n’avez encore choisi personne');
  await panel.getByRole('button', { name: 'Gérer mes personnes de confiance' }).click();
  const trustedBox = panel.getByTestId('file-trusted-people');
  await trustedBox.getByRole('button', { name: 'Ajouter une personne' }).click();
  await trustedBox.getByRole('button', { name: `Faire confiance à ${bob.fullName}` }).click();
  const send = panel.getByRole('button', { name: 'Cochez une ou plusieurs personnes' });
  await expect(send).toBeDisabled();
  await panel.getByRole('checkbox', { name: `Choisir ${bob.fullName}` }).check();
  await panel.getByRole('button', { name: 'Partager avec 1 personne' }).click();
  await expect(panel.getByTestId('share-permissions')).toContainText(bob.fullName);

  // Bob, sur une autre page, voit la pastille « nouveau fichier partagé » sur Fichiers.
  await expect(B.page.getByRole('button', { name: /^Fichiers/ }).locator('.sidebar__badge')).toHaveText('1');
  await B.page.getByRole('button', { name: /^Fichiers/ }).click();
  await expect(B.page.getByRole('button', { name: /^Fichiers/ }).locator('.sidebar__badge')).toHaveCount(0);
});
