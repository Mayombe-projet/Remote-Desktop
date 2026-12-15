import type * as NodeFs from 'node:fs';
import { existsSync, readFileSync } from 'node:fs';
import type * as NodeModule from 'node:module';
import type * as NodePath from 'node:path';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { closeAll, pair, PASSWORD, requireServices, tempDir } from './support';

/**
 * Application EMPAQUETÉE (`npm run pack:win`), en option :
 *  - `BUREAU_E2E_PACKAGED=exe`  : l'exécutable produit (doit être signé là où Windows bloque les
 *    applications non signées — contrôle intelligent des applications / Device Guard) ;
 *  - `BUREAU_E2E_PACKAGED=asar` : l'archive app.asar du paquet, lancée par le binaire Electron officiel
 *    (contenu du paquet vérifié, mais l'application ne se sait pas « empaquetée »).
 * Vérifie ce que seul le paquet révèle : modules natifs hors de l'archive asar, pages annexes
 * présentes, binaires des autres systèmes exclus, réglages de test ignorés (mode exe).
 */
const version = (
  JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as { version: string }
).version;
const unpacked = join(__dirname, '..', 'release', version, 'win-unpacked');
const exe = join(unpacked, 'Bureau à Distance.exe');
const asar = join(unpacked, 'resources', 'app.asar');
const mode = process.env['BUREAU_E2E_PACKAGED'];

test.beforeAll(requireServices);
test.afterAll(closeAll);

test('Application empaquetée : démarrage, connexion, module natif, garde-fous de production', async () => {
  test.skip(mode !== 'exe' && mode !== 'asar', 'activer avec BUREAU_E2E_PACKAGED=exe ou asar');
  test.skip(!existsSync(exe), `paquet absent : ${exe} (npm run pack:win)`);
  const packaged = mode === 'exe';
  test.setTimeout(90_000);
  const [alice] = await pair('pkg');
  const record = join(tempDir('bureau-input-'), 'input.jsonl');
  const app = await electron.launch({
    ...(packaged ? { executablePath: exe } : {}),
    args: [...(packaged ? [] : [asar]), `--user-data-dir=${tempDir('bureau-e2e-')}`],
    env: {
      ...(process.env as Record<string, string>),
      // Réglages de test : une application empaquetée doit les ignorer.
      ...(packaged
        ? { BUREAU_API_URL: 'http://127.0.0.1:9/api/v1', BUREAU_INPUT_DRIVER: `record:${record}` }
        : {}),
    },
  });
  try {
    const info = await app.evaluate(({ app: a }) => ({ packaged: a.isPackaged, version: a.getVersion() }));
    expect(info).toEqual({ packaged, version });

    // Connexion réelle : l'adresse compilée est utilisée, BUREAU_API_URL est ignoré.
    const page = await app.firstWindow();
    await page.getByLabel("E-mail ou nom d'utilisateur").fill(alice.username);
    await page.getByLabel('Mot de passe').fill(PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page.getByTestId('realtime-status')).toHaveText('Connecté');

    // Module natif chargé comme le fait le processus principal (depuis app.asar.unpacked).
    const native = await app.evaluate((_e, archive) => {
      const { createRequire } = process.getBuiltinModule('module') as Pick<
        typeof NodeModule,
        'createRequire'
      >;
      const { join: j } = process.getBuiltinModule('path') as typeof NodePath;
      const req = createRequire(j(archive, 'out', 'main', 'index.js'));
      const lib = req('@nut-tree-fork/libnut-win32') as { getMousePos(): { x: number; y: number } };
      const pos = lib.getMousePos();
      return { resolved: req.resolve('@nut-tree-fork/libnut-win32'), ok: Number.isFinite(pos.x) };
    }, asar);
    expect(native.ok).toBe(true);
    expect(native.resolved).toContain('app.asar');
    // Le binaire natif est bien hors de l'archive (un .node ne peut pas être chargé depuis asar).
    expect(
      existsSync(
        join(unpacked, 'resources', 'app.asar.unpacked', 'node_modules', '@nut-tree-fork', 'libnut-win32'),
      ),
    ).toBe(true);

    // Pages et préchargements annexes présents dans le paquet ; binaires des autres OS exclus.
    const files = await app.evaluate((_e, root) => {
      const fs = process.getBuiltinModule('fs') as typeof NodeFs;
      const { join: j } = process.getBuiltinModule('path') as typeof NodePath;
      return {
        indicator: fs.existsSync(j(root, 'out', 'renderer', 'indicator.html')),
        indicatorPreload: fs.existsSync(j(root, 'out', 'preload', 'indicator.js')),
        darwin: fs.existsSync(j(root, 'node_modules', '@nut-tree-fork', 'libnut-darwin')),
        linux: fs.existsSync(j(root, 'node_modules', '@nut-tree-fork', 'libnut-linux')),
      };
    }, asar);
    expect(files).toEqual({ indicator: true, indicatorPreload: true, darwin: false, linux: false });

    // Sans serveur de mises à jour compilé (ou hors paquet), la mise à jour automatique est désactivée.
    await page.getByRole('button', { name: 'Paramètres' }).click();
    await expect(page.getByTestId('update-status')).toContainText('Indisponibles');
    expect(existsSync(record)).toBe(false);
  } finally {
    await app.close().catch(() => undefined);
  }
});
