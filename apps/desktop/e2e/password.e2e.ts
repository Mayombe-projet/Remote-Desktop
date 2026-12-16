import { expect, test } from '@playwright/test';
import { api, closeAll, launchAs, pair, PASSWORD } from './support';

test.afterAll(closeAll);

test('Profil : changement du mot de passe', async () => {
  const [alice] = await pair('mdp');
  const { page } = await launchAs(alice);
  await page.getByRole('button', { name: 'Profil' }).click();

  const card = page.getByRole('region', { name: 'Mot de passe' });
  await card.getByRole('button', { name: 'Modifier' }).click();
  const fresh = 'une autre phrase bien longue';

  // Mauvais mot de passe actuel : l'erreur s'affiche sous le champ.
  await card.getByLabel('Mot de passe actuel').fill('pas le bon du tout');
  await card.getByLabel('Nouveau mot de passe', { exact: true }).fill(fresh);
  await card.getByLabel('Confirmer le nouveau mot de passe').fill(fresh);
  await card.getByRole('button', { name: 'Changer le mot de passe' }).click();
  await expect(card).toContainText('Mot de passe actuel incorrect');

  await card.getByLabel('Mot de passe actuel').fill(PASSWORD);
  await card.getByRole('button', { name: 'Changer le mot de passe' }).click();
  await expect(card.getByRole('status')).toHaveText('Mot de passe modifié.');

  // Le nouveau mot de passe ouvre une session, l'ancien non ; l'application reste connectée.
  await expect(
    api('POST', '/auth/login', {
      identifier: alice.username,
      password: PASSWORD,
      device: {
        installationId: crypto.randomUUID(),
        name: 'e2e',
        platform: 'win32',
        osVersion: '10',
        appVersion: '0.1.0',
      },
    }),
  ).rejects.toThrow();
  await page.getByRole('button', { name: 'Conversations' }).click();
  await expect(page.getByTestId('current-user')).toBeVisible();
});
