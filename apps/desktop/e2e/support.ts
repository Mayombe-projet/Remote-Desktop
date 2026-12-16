import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _electron as electron,
  type ElectronApplication,
  expect,
  type Locator,
  type Page,
} from '@playwright/test';

/** Aides partagées par les scénarios E2E à plusieurs applications (bureau distant, résilience). */
export type MediaEl = { videoWidth: number; currentTime: number };

const appDir = join(__dirname, '..');
export const API = process.env['MAIN_VITE_API_URL'] ?? 'http://localhost:3000/api/v1';
const MAILPIT = process.env['MAILPIT_URL'] ?? 'http://localhost:8025';
export const PASSWORD = 'une phrase de passe solide';
// Périphériques simulés, mais PAS d'acceptation automatique des autorisations
// (--use-fake-ui-for-media-stream) : les autorisations passent par les vrais gestionnaires de
// l'application, comme chez l'utilisateur. Cette option masquait le refus de la capture d'écran.
const FAKE_MEDIA = ['--use-fake-device-for-media-stream'];
const openApps: ElectronApplication[] = [];
const dirs: string[] = [];

export interface Account {
  username: string;
  fullName: string;
}

export async function api<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}`);
  return (res.status === 204 ? null : await res.json()) as T;
}

/** Confirme l'adresse via le lien réellement envoyé (exigé pour autoriser le contrôle à distance). */
export async function verifyEmail(to: string): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const list = (await (await fetch(`${MAILPIT}/api/v1/messages`)).json()) as {
      messages: { ID: string; To: { Address: string }[] }[];
    };
    const msg = list.messages.find((m) => m.To.some((t) => t.Address === to));
    if (msg) {
      const full = (await (await fetch(`${MAILPIT}/api/v1/message/${msg.ID}`)).json()) as { Text: string };
      const token = /verify-email\?token=([\w-]+)/.exec(full.Text)?.[1];
      if (!token) throw new Error('Lien de vérification introuvable');
      await api('POST', '/auth/verify-email', { token });
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Aucun e-mail reçu pour ${to}`);
}

/** Deux comptes reliés par une conversation (condition pour voir l'appareil de l'autre). */
export async function pair(tag: string): Promise<[Account, Account]> {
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
    identifier: b.username,
    password: PASSWORD,
    device: {
      installationId: crypto.randomUUID(),
      name: 'setup',
      platform: 'win32',
      osVersion: '10',
      appVersion: '0.1.0',
    },
  });
  await api('POST', '/conversations', { type: 'DIRECT', userId: ids[0] }, login.accessToken);
  await verifyEmail(`${a.username}@example.com`);
  return [a, b];
}

export async function launchAs(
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

/** Réponse programmée à la boîte de dialogue de consentement (0 refuser, 1 vue, 2 vue et contrôle). */
export async function answerConsent(app: ElectronApplication, response: 0 | 1 | 2): Promise<void> {
  await app.evaluate(({ dialog }, r) => {
    const g = globalThis as unknown as { consentMessages: string[] };
    g.consentMessages ??= [];
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as { message: string; buttons: string[] };
      g.consentMessages.push(`${options.message} | ${options.buttons.join(' / ')}`);
      return { response: r, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, response);
}

export async function consentMessages(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => (globalThis as unknown as { consentMessages?: string[] }).consentMessages ?? []);
}

export async function isPlaying(video: Locator): Promise<boolean> {
  const first = await video.evaluate((v) => ({
    w: (v as unknown as MediaEl).videoWidth,
    t: (v as unknown as MediaEl).currentTime,
  }));
  await new Promise((r) => setTimeout(r, 600));
  const second = await video.evaluate((v) => (v as unknown as MediaEl).currentTime);
  return first.w > 0 && second > first.t;
}

export function recorded(file: string): { kind: string; [k: string]: unknown }[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { kind: string });
}

/** Valeur obligatoire : échoue clairement si elle manque. */
export function required<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what} introuvable`);
  return value;
}

export async function indicatorPage(app: ElectronApplication): Promise<Page | undefined> {
  return app.windows().find((w) => w.url().endsWith('indicator.html'));
}

/** Vérifie que l'API et le PeerServer de test tournent. */
export async function requireServices(): Promise<void> {
  const health = await fetch(`${API}/health/ready`).catch(() => null);
  if (!health?.ok) throw new Error(`API indisponible sur ${API} : npm run start:e2e -w @bureau/api`);
  const peer = await fetch('http://localhost:9100/').catch(() => null);
  if (!peer?.ok) throw new Error('PeerServer indisponible sur :9100 : npm run start -w @bureau/peer-server');
}

/** Ferme les applications lancées et supprime leurs dossiers temporaires. */
export async function closeAll(): Promise<void> {
  await Promise.all(openApps.splice(0).map((a) => a.close().catch(() => undefined)));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/** Dossier temporaire supprimé avec les applications. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
