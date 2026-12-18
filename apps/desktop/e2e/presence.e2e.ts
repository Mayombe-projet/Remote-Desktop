import { expect, test } from '@playwright/test';
import { api, closeAll, launchAs, pair, PASSWORD, required } from './support';

test.afterAll(closeAll);

type OverlayCall = { empty: boolean; size: number; label: string };
type Spy = typeof globalThis & { __overlay?: OverlayCall[] };

test('Pastille des non-lus sur l’icône ; fermer la fenêtre la range sans quitter', async () => {
  const [alice, bob] = await pair('tray');
  const A = await launchAs(alice);
  await A.page.getByRole('button', { name: 'Accueil' }).click();

  // Espion sur la pastille de la barre des tâches (Windows).
  await A.app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    if (!w) throw new Error('fenêtre principale absente');
    const seen: OverlayCall[] = [];
    (globalThis as Spy).__overlay = seen;
    const orig = w.setOverlayIcon.bind(w);
    w.setOverlayIcon = (img, label) => {
      seen.push({ empty: !img || img.isEmpty(), size: img ? img.getSize().width : 0, label });
      orig(img, label);
    };
  });

  // Bob écrit à Alice.
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: bob.username,
    password: PASSWORD,
    device: {
      installationId: crypto.randomUUID(),
      name: 'e2e',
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
  const id = required(convs.conversations[0], 'conversation').id;
  await api(
    'POST',
    `/conversations/${id}/messages`,
    { body: 'coucou', clientMessageId: crypto.randomUUID() },
    login.accessToken,
  );

  await expect(A.page.locator('.sidebar__badge').first()).toHaveText('1');
  await expect
    .poll(() => A.app.evaluate(() => (globalThis as Spy).__overlay?.at(-1)))
    .toEqual({ empty: false, size: 16, label: '1 message non lu' });

  // Fermer la fenêtre : elle est rangée dans la zone de notification, l'application continue.
  // (Les cartes de notification sont des fenêtres à part : on vise la fenêtre principale.)
  await A.app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => !w.webContents.getURL().startsWith('data:'))
      ?.close(),
  );
  await expect
    .poll(() =>
      A.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .filter((w) => !w.webContents.getURL().startsWith('data:'))
          .map((w) => ({ visible: w.isVisible(), destroyed: w.isDestroyed() })),
      ),
    )
    .toEqual([{ visible: false, destroyed: false }]);
});
