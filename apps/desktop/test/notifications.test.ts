import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AppSection,
  appSettingsSchema,
  type Call,
  inQuietHours,
  type Message,
  type NotificationSettings,
  type RendererEvent,
} from '@bureau/shared';
import { describe, expect, it } from 'vitest';
import { type NotificationRequest, Notifier } from '../src/main/notifications/notifier';
import { AppSettingsStore } from '../src/main/settings/app-settings';

const ME = '00000000-0000-4000-8000-000000000001';
const BOB = '00000000-0000-4000-8000-000000000002';
const CONV = '00000000-0000-4000-8000-0000000000c1';
const CALL = '00000000-0000-4000-8000-0000000000a1';

const user = (id: string, fullName: string) => ({
  id,
  username: fullName.toLowerCase(),
  fullName,
  avatarId: null,
});

function message(body: string, senderId = BOB): Message {
  return {
    id: crypto.randomUUID(),
    conversationId: CONV,
    clientMessageId: crypto.randomUUID(),
    sender: user(senderId, senderId === BOB ? 'Bob' : 'Moi'),
    body,
    replyTo: null,
    reactions: [],
    attachments: [],
    createdAt: new Date().toISOString(),
    editedAt: null,
    deletedAt: null,
  } as Message;
}

function call(status: Call['status'] = 'RINGING'): Call {
  return {
    id: CALL,
    conversationId: CONV,
    title: 'Bob',
    type: 'VIDEO',
    status,
    topology: 'MESH',
    initiator: user(BOB, 'Bob'),
    participants: [
      { user: user(BOB, 'Bob'), status: 'JOINED' },
      { user: user(ME, 'Moi'), status: 'INVITED' },
    ],
    createdAt: new Date().toISOString(),
    startedAt: null,
    endedAt: null,
  } as unknown as Call;
}

function setup(
  opts: {
    focused?: boolean;
    section?: AppSection;
    open?: string | null;
    visible?: boolean;
    settings?: Partial<NotificationSettings>;
  } = {},
) {
  const shown: NotificationRequest[] = [];
  const closed: string[] = [];
  const rung: string[] = [];
  const ended: string[] = [];
  const settings = { ...appSettingsSchema.parse({}).notifications, ...opts.settings };
  const n = new Notifier({
    show: (x) => shown.push(x),
    close: (k) => closed.push(k),
    attention: () => undefined,
    ring: (c: { id: string }) => void rung.push(c.id),
    ringEnd: (id: string) => void ended.push(id),
    isFocused: () => opts.focused ?? false,
    isVisible: () => opts.visible ?? false,
    context: () => ({ section: opts.section ?? 'dashboard', conversationId: opts.open ?? null }),
    myUserId: () => ME,
    settings: () => settings,
    conversation: () => Promise.resolve({ title: 'Bob', group: false }),
  });
  const emit = (event: RendererEvent) => n.handle(event);
  return { shown, closed, rung, ended, emit };
}

describe('Notifier', () => {
  it('notifie un message reçu, avec son contenu, et regroupe les suivants', async () => {
    const { shown, emit } = setup();
    await emit({ type: 'message:new', payload: { message: message('Salut !') } });
    await emit({ type: 'message:new', payload: { message: message('Tu es là ?') } });
    expect(shown).toHaveLength(2);
    expect(shown[0]).toMatchObject({ title: 'Bob', body: 'Salut !', key: `conv:${CONV}` });
    expect(shown[1]?.body).toContain('(2 nouveaux messages)');
    expect(shown[1]?.target).toEqual({ section: 'conversations', conversationId: CONV });
  });

  it('ne notifie ni mes propres messages, ni la conversation affichée, ni une conversation en sourdine', async () => {
    const own = setup();
    await own.emit({ type: 'message:new', payload: { message: message('moi', ME) } });
    expect(own.shown).toHaveLength(0);

    const visible = setup({ focused: true, section: 'conversations', open: CONV });
    await visible.emit({ type: 'message:new', payload: { message: message('vu') } });
    expect(visible.shown).toHaveLength(0);

    const muted = setup({ settings: { mutedConversations: [CONV] } });
    await muted.emit({ type: 'message:new', payload: { message: message('chut') } });
    expect(muted.shown).toHaveLength(0);
  });

  it('masque le contenu si l’aperçu est désactivé', async () => {
    const { shown, emit } = setup({ settings: { preview: false } });
    await emit({ type: 'message:new', payload: { message: message('secret') } });
    expect(shown[0]?.body).toBe('Nouveau message');
  });

  it('respecte l’interrupteur général', async () => {
    const { shown, emit } = setup({ settings: { enabled: false } });
    await emit({ type: 'message:new', payload: { message: message('x') } });
    await emit({ type: 'call:incoming', payload: { call: call() } });
    expect(shown).toHaveLength(0);
  });

  it('appel entrant : carte d’appel (même notifications coupées), puis appel manqué', async () => {
    const { shown, rung, ended, emit } = setup();
    await emit({ type: 'call:incoming', payload: { call: call() } });
    expect(rung).toEqual([CALL]);
    expect(shown).toHaveLength(0);
    await emit({ type: 'call:ended', payload: { callId: CALL, reason: 'missed' } });
    expect(ended).toEqual([CALL]);
    expect(shown[0]).toMatchObject({ title: 'Appel manqué', key: `missed:${CALL}` });

    const off = setup({ settings: { enabled: false } });
    await off.emit({ type: 'call:incoming', payload: { call: call() } });
    expect(off.rung).toEqual([CALL]);
  });

  it('notifie une demande de contrôle à distance reçue', async () => {
    const { shown, emit } = setup();
    const session = {
      id: '00000000-0000-4000-8000-0000000000d1',
      myRole: 'HOST',
      host: { user: user(ME, 'Moi'), device: { id: CONV, name: 'PC-Bureau', platform: 'win32' } },
      controller: { user: user(BOB, 'Bob'), device: null },
    };
    await emit({ type: 'remote:request', payload: { session } } as unknown as RendererEvent);
    expect(shown[0]?.title).toBe('Demande de contrôle à distance');
    expect(shown[0]?.body).toContain('Bob');
    expect(shown[0]?.body).toContain('PC-Bureau');
  });
});

describe('inQuietHours', () => {
  const q = (from: string, to: string) => ({ enabled: true, from, to, allowCalls: true });
  const at = (h: number, m = 0) => new Date(2026, 11, 16, h, m);
  it('gère une plage qui passe minuit', () => {
    expect(inQuietHours(q('22:00', '07:00'), at(23))).toBe(true);
    expect(inQuietHours(q('22:00', '07:00'), at(6, 59))).toBe(true);
    expect(inQuietHours(q('22:00', '07:00'), at(7))).toBe(false);
    expect(inQuietHours(q('22:00', '07:00'), at(12))).toBe(false);
  });
  it('gère une plage dans la journée, et l’état désactivé', () => {
    expect(inQuietHours(q('12:00', '14:00'), at(13))).toBe(true);
    expect(inQuietHours({ ...q('12:00', '14:00'), enabled: false }, at(13))).toBe(false);
  });
});

describe('AppSettingsStore', () => {
  it('enregistre sur disque et relit après redémarrage', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'settings-')), 'settings.json');
    const a = new AppSettingsStore(file);
    a.update({ appearance: { theme: 'dark' }, notifications: { quietHours: { enabled: true } } });
    a.mute(CONV, true);
    const b = new AppSettingsStore(file);
    expect(b.get().appearance.theme).toBe('dark');
    expect(b.get().notifications.quietHours).toMatchObject({ enabled: true, from: '22:00' });
    expect(b.get().notifications.mutedConversations).toEqual([CONV]);
  });

  it('complète un fichier d’une version antérieure et ignore un fichier illisible', () => {
    const dir = mkdtempSync(join(tmpdir(), 'settings-'));
    const old = join(dir, 'old.json');
    writeFileSync(old, JSON.stringify({ appearance: { theme: 'light' } }));
    const s = new AppSettingsStore(old).get();
    expect(s.appearance.theme).toBe('light');
    expect(s.chat.enterToSend).toBe(true);

    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{pas du json');
    expect(new AppSettingsStore(bad).get().appearance.theme).toBe('system');
  });

  it('la réinitialisation conserve les conversations en sourdine', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'settings-')), 'settings.json');
    const store = new AppSettingsStore(file);
    store.update({ chat: { enterToSend: false } });
    store.mute(CONV, true);
    const reset = store.reset();
    expect(reset.chat.enterToSend).toBe(true);
    expect(reset.notifications.mutedConversations).toEqual([CONV]);
    expect(JSON.parse(readFileSync(file, 'utf8')).chat.enterToSend).toBe(true);
  });
});
