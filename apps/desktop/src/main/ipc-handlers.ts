import { mkdir } from 'node:fs/promises';
import {
  callSchema,
  callSessionSchema,
  filePermissionSchema,
  fileSchema,
  conversationDetailSchema,
  conversationSummarySchema,
  deviceSummarySchema,
  messagePageSchema,
  messageSchema,
  myProfileSchema,
  remoteConnectionSchema,
  remoteDeviceSchema,
  remoteSessionSchema,
  trustedPersonSchema,
  SocketEvent,
  sessionSummarySchema,
  userSummarySchema,
  mfaEnableResultSchema,
  mfaStatusSchema,
  totpSetupSchema,
} from '@bureau/shared';
import type { CallRecordings } from './media/call-recordings';
import type { NotificationCenter } from './notifications/notification-center';
import type { AppSettingsStore } from './settings/app-settings';
import { z } from 'zod';
import type { ApiGateway } from './auth/api-gateway';
import type { AuthManager } from './auth/auth-manager';
import type { FileTransfers } from './files/file-transfers';
import type { IpcHandlers } from './ipc-dispatcher';
import type { RealtimeClient } from './realtime/realtime-client';
import type { RemoteHost } from './remote/remote-host';
import type { UpdateManager } from './updates/update-manager';
import type { AvatarCache } from './users/avatar-cache';

export interface HandlerDeps {
  auth: AuthManager;
  gateway: ApiGateway;
  realtime: Pick<RealtimeClient, 'isConnected' | 'send'>;
  appInfo(): { version: string; platform: string; electron: string };
  updates: Pick<UpdateManager, 'state' | 'check' | 'install'>;
  setTheme(mode: 'light' | 'dark' | 'system'): { shouldUseDarkColors: boolean };
  transfers: FileTransfers;
  copyText(text: string): void;
  recordings: CallRecordings;
  openFolder(path: string): Promise<string>;
  /** Pastille des non-lus sur l'icône de l'application. */
  setBadge(count: number, overlay: string | null, scale: number): void;
  /** Force le relais TURN pour les appels (diagnostic, réseaux restrictifs). */
  forceRelay: boolean;
  listScreenSources(): Promise<{ id: string; name: string; kind: 'screen' | 'window'; thumbnail: string }[]>;
  selectScreenSource(sourceId: string): void;
  /** Affiche un fichier dans l'explorateur (chemin connu du seul processus principal). */
  reveal(path: string): void;
  /** Côté ordinateur contrôlé : validation et exécution des entrées, arrêt immédiat. */
  remoteHost: Pick<RemoteHost, 'handleInput' | 'stop'>;
  avatars: AvatarCache;
  notifications: Pick<NotificationCenter, 'setContext' | 'test'>;
  settings: AppSettingsStore;
}

const nothing = z.null();
const detail = z.object({ conversation: conversationDetailSchema });
const oneMessage = z.object({ message: messageSchema });
const enc = encodeURIComponent;

/** Implémentation des canaux IPC : chaque canal correspond à un appel métier précis. */
export function createIpcHandlers({
  auth,
  gateway,
  realtime,
  appInfo,
  updates,
  setTheme,
  transfers,
  copyText,
  recordings,
  openFolder,
  setBadge,
  reveal,
  forceRelay,
  listScreenSources,
  selectScreenSource,
  remoteHost,
  avatars,
  notifications,
  settings,
}: HandlerDeps): IpcHandlers {
  return {
    'app:get-info': () => appInfo(),
    'app:update-state': () => updates.state,
    'app:update-check': () => updates.check(),
    'app:update-install': () => ({ restarting: updates.install() }),
    'theme:set': ({ mode }) => setTheme(mode),
    'app:set-context': ({ section, conversationId }) => {
      notifications.setContext(section, conversationId);
      return null;
    },
    'app:set-badge': ({ count, overlay, scale }) => {
      setBadge(count, overlay, scale);
      return null;
    },
    'settings:get': () => settings.get(),
    'settings:update': (patch) => settings.update(patch),
    'settings:reset': () => settings.reset(),
    'notifications:mute': ({ conversationId, muted }) => settings.mute(conversationId, muted),
    'notifications:test': () => {
      notifications.test();
      return null;
    },

    'auth:register': (input) => auth.register(input),
    'auth:login': ({ identifier, password }) => auth.login(identifier, password),
    'auth:restore': () => auth.restore(),
    'auth:mfa-verify': ({ method, code }) => auth.verifyMfa(method, code),
    'auth:mfa-send-email': () => auth.sendMfaEmail(),
    'mfa:status': async () => {
      const r = await gateway.request('GET', '/auth/mfa', z.object({ status: mfaStatusSchema }));
      return r.ok ? { ok: true, data: r.data.status } : r;
    },
    'mfa:totp-setup': async (body) => {
      const r = await gateway.request(
        'POST',
        '/auth/mfa/totp/setup',
        z.object({ setup: totpSetupSchema }),
        body,
      );
      return r.ok ? { ok: true, data: r.data.setup } : r;
    },
    'mfa:totp-enable': (body) =>
      gateway.request('POST', '/auth/mfa/totp/enable', mfaEnableResultSchema, body),
    'mfa:totp-disable': async (body) => {
      const r = await gateway.request(
        'POST',
        '/auth/mfa/totp/disable',
        z.object({ status: mfaStatusSchema }),
        body,
      );
      return r.ok ? { ok: true, data: r.data.status } : r;
    },
    'mfa:email-setup': (body) => gateway.request('POST', '/auth/mfa/email/setup', nothing, body),
    'mfa:email-enable': (body) =>
      gateway.request('POST', '/auth/mfa/email/enable', mfaEnableResultSchema, body),
    'mfa:email-disable': async (body) => {
      const r = await gateway.request(
        'POST',
        '/auth/mfa/email/disable',
        z.object({ status: mfaStatusSchema }),
        body,
      );
      return r.ok ? { ok: true, data: r.data.status } : r;
    },
    'mfa:recovery-codes': async (body) => {
      const r = await gateway.request(
        'POST',
        '/auth/mfa/recovery-codes',
        z.object({ recoveryCodes: z.array(z.string()) }),
        body,
      );
      return r.ok ? { ok: true, data: r.data.recoveryCodes } : r;
    },
    'auth:logout': () => auth.logout(),
    'auth:forgot-password': ({ email }) => auth.forgotPassword(email),
    'auth:reset-password': ({ token, password }) => auth.resetPassword(token, password),
    'auth:change-password': async ({ currentPassword, newPassword }) => {
      const r = await gateway.request('POST', '/auth/change-password', nothing, {
        currentPassword,
        newPassword,
      });
      return r.ok ? { ok: true, data: null } : r;
    },
    'auth:resend-verification': async () => {
      const r = await gateway.request('POST', '/auth/verify-email/resend', z.object({ message: z.string() }));
      return r.ok ? { ok: true, data: null } : r;
    },

    'users:get-me': async () => {
      const r = await gateway.request('GET', '/users/me', z.object({ user: myProfileSchema }));
      if (!r.ok) return r;
      auth.updateUser(r.data.user);
      return { ok: true, data: r.data.user };
    },
    'users:set-avatar': async (upload) => {
      const r = await gateway.request('PUT', '/users/me/avatar', z.object({ user: myProfileSchema }), upload);
      if (!r.ok) return r;
      auth.updateUser(r.data.user);
      if (r.data.user.avatarId) {
        avatars.remember(r.data.user.avatarId, `data:${upload.contentType};base64,${upload.data}`);
      }
      return { ok: true, data: r.data.user };
    },
    'users:remove-avatar': async () => {
      const r = await gateway.request('DELETE', '/users/me/avatar', z.object({ user: myProfileSchema }));
      if (!r.ok) return r;
      auth.updateUser(r.data.user);
      return { ok: true, data: r.data.user };
    },
    'users:get-avatar': ({ userId, avatarId }) => avatars.get(userId, avatarId),
    'users:update-me': async (changes) => {
      const r = await gateway.request('PATCH', '/users/me', z.object({ user: myProfileSchema }), changes);
      if (!r.ok) return r;
      auth.updateUser(r.data.user);
      return { ok: true, data: r.data.user };
    },

    'devices:list': async () => {
      const r = await gateway.request('GET', '/devices', z.object({ devices: z.array(deviceSummarySchema) }));
      return r.ok ? { ok: true, data: r.data.devices } : r;
    },
    'devices:update': async ({ deviceId, changes }) => {
      const r = await gateway.request(
        'PATCH',
        `/devices/${encodeURIComponent(deviceId)}`,
        z.object({ device: deviceSummarySchema }),
        changes,
      );
      return r.ok ? { ok: true, data: r.data.device } : r;
    },
    'devices:revoke': async ({ deviceId }) => {
      const r = await gateway.request('DELETE', `/devices/${encodeURIComponent(deviceId)}`, nothing);
      return r.ok ? { ok: true, data: null } : r;
    },

    'sessions:list': async () => {
      const r = await gateway.request(
        'GET',
        '/auth/sessions',
        z.object({ sessions: z.array(sessionSummarySchema) }),
      );
      return r.ok ? { ok: true, data: r.data.sessions } : r;
    },
    'sessions:revoke': async ({ sessionId }) => {
      const r = await gateway.request('DELETE', `/auth/sessions/${encodeURIComponent(sessionId)}`, nothing);
      return r.ok ? { ok: true, data: null } : r;
    },
    'sessions:revoke-all': async () => {
      const r = await gateway.request('POST', '/auth/logout-all', z.object({ revoked: z.number() }));
      if (!r.ok) return r;
      // Toutes les sessions, y compris celle-ci, sont fermées.
      auth.expire();
      return { ok: true, data: null };
    },

    'users:online-contacts': async () => {
      const r = await gateway.request(
        'GET',
        '/users/contacts/online',
        z.object({ users: z.array(userSummarySchema) }),
      );
      return r.ok ? { ok: true, data: r.data.users } : r;
    },
    'users:search': async ({ q }) => {
      const r = await gateway.request(
        'GET',
        `/users?q=${enc(q)}`,
        z.object({ users: z.array(userSummarySchema) }),
      );
      return r.ok ? { ok: true, data: r.data.users } : r;
    },

    // ── Chat ──
    'conversations:list': async () => {
      const r = await gateway.request(
        'GET',
        '/conversations',
        z.object({ conversations: z.array(conversationSummarySchema) }),
      );
      return r.ok ? { ok: true, data: r.data.conversations } : r;
    },
    'conversations:get': async ({ conversationId }) => {
      const r = await gateway.request('GET', `/conversations/${enc(conversationId)}`, detail);
      return r.ok ? { ok: true, data: r.data.conversation } : r;
    },
    'conversations:create': async (input) => {
      const r = await gateway.request('POST', '/conversations', detail, input);
      return r.ok ? { ok: true, data: r.data.conversation } : r;
    },
    'conversations:update': async ({ conversationId, changes }) => {
      const r = await gateway.request('PATCH', `/conversations/${enc(conversationId)}`, detail, changes);
      return r.ok ? { ok: true, data: r.data.conversation } : r;
    },
    'conversations:delete': async ({ conversationId }) => {
      const r = await gateway.request('DELETE', `/conversations/${enc(conversationId)}`, nothing);
      return r.ok ? { ok: true, data: null } : r;
    },
    'conversations:add-members': async ({ conversationId, userIds }) => {
      const r = await gateway.request('POST', `/conversations/${enc(conversationId)}/members`, detail, {
        userIds,
      });
      return r.ok ? { ok: true, data: r.data.conversation } : r;
    },
    'conversations:remove-member': async ({ conversationId, userId }) => {
      const r = await gateway.request(
        'DELETE',
        `/conversations/${enc(conversationId)}/members/${enc(userId)}`,
        nothing,
      );
      return r.ok ? { ok: true, data: null } : r;
    },
    'conversations:set-role': async ({ conversationId, userId, role }) => {
      const r = await gateway.request(
        'PATCH',
        `/conversations/${enc(conversationId)}/members/${enc(userId)}`,
        detail,
        { role },
      );
      return r.ok ? { ok: true, data: r.data.conversation } : r;
    },
    'messages:list': async ({ conversationId, before, limit }) => {
      const query = new URLSearchParams();
      if (before) query.set('before', before);
      if (limit) query.set('limit', String(limit));
      const r = await gateway.request(
        'GET',
        `/conversations/${enc(conversationId)}/messages?${query}`,
        messagePageSchema,
      );
      return r.ok ? { ok: true, data: r.data } : r;
    },
    'messages:send': async ({ conversationId, ...message }) => {
      const r = await gateway.request(
        'POST',
        `/conversations/${enc(conversationId)}/messages`,
        oneMessage,
        message,
      );
      return r.ok ? { ok: true, data: r.data.message } : r;
    },
    'messages:edit': async ({ messageId, body }) => {
      const r = await gateway.request('PATCH', `/messages/${enc(messageId)}`, oneMessage, { body });
      return r.ok ? { ok: true, data: r.data.message } : r;
    },
    'messages:delete': async ({ messageId }) => {
      const r = await gateway.request('DELETE', `/messages/${enc(messageId)}`, nothing);
      return r.ok ? { ok: true, data: null } : r;
    },
    'messages:react': async ({ messageId, emoji, add }) => {
      const r = await gateway.request(
        add ? 'PUT' : 'DELETE',
        `/messages/${enc(messageId)}/reactions/${enc(emoji)}`,
        oneMessage,
      );
      return r.ok ? { ok: true, data: r.data.message } : r;
    },
    'messages:mark-read': async ({ conversationId, messageId }) => {
      const r = await gateway.request('POST', `/conversations/${enc(conversationId)}/read`, nothing, {
        messageId,
      });
      return r.ok ? { ok: true, data: null } : r;
    },
    'typing:set': async ({ conversationId, typing }) => ({
      sent: await realtime.send(typing ? SocketEvent.TypingStart : SocketEvent.TypingStop, {
        conversationId,
      }),
    }),

    // ── Fichiers ──
    'files:list': async ({ scope }) => {
      const r = await gateway.request(
        'GET',
        `/files?scope=${scope}`,
        z.object({ files: z.array(fileSchema) }),
      );
      return r.ok ? { ok: true, data: r.data.files } : r;
    },
    'files:pick-and-upload': () => transfers.pickAndUpload(),
    'files:upload-voice': ({ data }) => transfers.uploadVoice(data),
    'files:audio': ({ fileId }) => transfers.audio(fileId),
    'files:cancel-transfer': ({ transferId }) => ({ canceled: transfers.cancel(transferId) }),
    'files:download': ({ fileId }) => transfers.download(fileId),
    'files:reveal': ({ transferId }) => {
      const path = transfers.downloadedPath(transferId);
      if (path) reveal(path);
      return { shown: path !== undefined };
    },
    'files:preview': ({ fileId }) => transfers.preview(fileId),
    'files:rename': async ({ fileId, displayName }) => {
      const r = await gateway.request('PATCH', `/files/${enc(fileId)}`, z.object({ file: fileSchema }), {
        displayName,
      });
      return r.ok ? { ok: true, data: r.data.file } : r;
    },
    'files:delete': async ({ fileId }) => {
      const r = await gateway.request('DELETE', `/files/${enc(fileId)}`, nothing);
      return r.ok ? { ok: true, data: null } : r;
    },
    'files:permissions': async ({ fileId }) => {
      const r = await gateway.request(
        'GET',
        `/files/${enc(fileId)}/permissions`,
        z.object({ permissions: z.array(filePermissionSchema) }),
      );
      return r.ok ? { ok: true, data: r.data.permissions } : r;
    },
    'files:share': async ({ fileId, userId, conversationId }) => {
      if ((userId === undefined) === (conversationId === undefined)) {
        return {
          ok: false,
          error: { code: 'VALIDATION_FAILED', message: 'Choisissez une personne ou une conversation.' },
        };
      }
      const r = await gateway.request(
        'POST',
        `/files/${enc(fileId)}/share`,
        z.object({ permission: filePermissionSchema }),
        userId ? { userId } : { conversationId },
      );
      return r.ok ? { ok: true, data: r.data.permission } : r;
    },
    'files:unshare': async ({ fileId, permissionId }) => {
      const r = await gateway.request(
        'DELETE',
        `/files/${enc(fileId)}/permissions/${enc(permissionId)}`,
        nothing,
      );
      return r.ok ? { ok: true, data: null } : r;
    },
    'files:trusted': async () => {
      const r = await gateway.request(
        'GET',
        '/files/trusted',
        z.object({ people: z.array(trustedPersonSchema) }),
      );
      return r.ok ? { ok: true, data: r.data.people } : r;
    },
    'files:trust': async ({ userId }) => {
      const r = await gateway.request(
        'PUT',
        `/files/trusted/${enc(userId)}`,
        z.object({ people: z.array(trustedPersonSchema) }),
      );
      return r.ok ? { ok: true, data: r.data.people } : r;
    },
    'files:untrust': async ({ userId }) => {
      const r = await gateway.request(
        'DELETE',
        `/files/trusted/${enc(userId)}`,
        z.object({ people: z.array(trustedPersonSchema) }),
      );
      return r.ok ? { ok: true, data: r.data.people } : r;
    },
    'clipboard:write-text': ({ text }) => {
      copyText(text);
      return { copied: true };
    },

    // ── Appels ──
    'calls:start': async (input) => {
      const r = await gateway.request('POST', '/calls', callSessionSchema, input);
      return r.ok ? { ok: true, data: { ...r.data, iceTransportPolicy: forceRelay ? 'relay' : 'all' } } : r;
    },
    'calls:join': async ({ callId }) => {
      const r = await gateway.request('POST', `/calls/${enc(callId)}/join`, callSessionSchema);
      return r.ok ? { ok: true, data: { ...r.data, iceTransportPolicy: forceRelay ? 'relay' : 'all' } } : r;
    },
    'calls:reject': async ({ callId }) => {
      const r = await gateway.request('POST', `/calls/${enc(callId)}/reject`, nothing);
      return r.ok ? { ok: true, data: null } : r;
    },
    'calls:leave': async ({ callId }) => {
      const r = await gateway.request('POST', `/calls/${enc(callId)}/leave`, nothing);
      return r.ok ? { ok: true, data: null } : r;
    },
    'calls:end': async ({ callId }) => {
      const r = await gateway.request('POST', `/calls/${enc(callId)}/end`, nothing);
      return r.ok ? { ok: true, data: null } : r;
    },
    'calls:get': async ({ callId }) => {
      const r = await gateway.request('GET', `/calls/${enc(callId)}`, z.object({ call: callSchema }));
      return r.ok ? { ok: true, data: r.data.call } : r;
    },
    'calls:ongoing': async () => {
      const r = await gateway.request('GET', '/calls/ongoing', z.object({ calls: z.array(callSchema) }));
      return r.ok ? { ok: true, data: r.data.calls } : r;
    },
    'calls:history': async () => {
      const r = await gateway.request('GET', '/calls', z.object({ calls: z.array(callSchema) }));
      return r.ok ? { ok: true, data: r.data.calls } : r;
    },
    'calls:recording-start': async ({ title }) => {
      try {
        return { ok: true, data: { recordingId: await recordings.start(title) } };
      } catch {
        return { ok: false, error: { code: 'RECORDING_FAILED', message: 'Impossible de créer le fichier.' } };
      }
    },
    'calls:recording-chunk': async ({ recordingId, data }) => {
      try {
        await recordings.append(recordingId, data);
        return { ok: true, data: null };
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Écriture impossible.';
        return { ok: false, error: { code: 'RECORDING_FAILED', message } };
      }
    },
    'calls:recording-stop': async ({ recordingId }) => {
      try {
        return { ok: true, data: await recordings.stop(recordingId) };
      } catch {
        return { ok: false, error: { code: 'NOT_FOUND', message: 'Enregistrement introuvable.' } };
      }
    },
    'recordings:list': async () => ({
      ok: true,
      data: { folder: recordings.folder(), items: await recordings.list() },
    }),
    'recordings:reveal': ({ name }) =>
      recordings.revealByName(name)
        ? { ok: true, data: null }
        : { ok: false, error: { code: 'NOT_FOUND', message: 'Enregistrement introuvable.' } },
    'recordings:trash': async ({ name }) => {
      try {
        if (await recordings.trash(name)) return { ok: true, data: null };
        return { ok: false, error: { code: 'CONFLICT', message: 'Cet enregistrement est en cours.' } };
      } catch {
        return { ok: false, error: { code: 'NOT_FOUND', message: 'Suppression impossible.' } };
      }
    },
    'recordings:open-folder': async () => {
      await mkdir(recordings.folder(), { recursive: true });
      const error = await openFolder(recordings.folder());
      return error ? { ok: false, error: { code: 'NOT_FOUND', message: error } } : { ok: true, data: null };
    },
    'calls:recording-reveal': ({ recordingId }) =>
      recordings.reveal(recordingId)
        ? { ok: true, data: null }
        : { ok: false, error: { code: 'NOT_FOUND', message: 'Enregistrement introuvable.' } },
    'calls:media-state': async ({ callId, media }) => ({
      sent: await realtime.send(SocketEvent.CallMediaState, { callId, media }),
    }),
    'screen:list-sources': () => listScreenSources(),
    'screen:select-source': ({ sourceId }) => {
      selectScreenSource(sourceId);
      return { selected: true };
    },

    // ── Bureau à distance ──
    'remote:devices': async () => {
      const r = await gateway.request(
        'GET',
        '/remote-sessions/devices',
        z.object({ devices: z.array(remoteDeviceSchema) }),
      );
      return r.ok ? { ok: true, data: r.data.devices } : r;
    },
    'remote:history': async () => {
      const r = await gateway.request(
        'GET',
        '/remote-sessions',
        z.object({ sessions: z.array(remoteSessionSchema) }),
      );
      return r.ok ? { ok: true, data: r.data.sessions } : r;
    },
    'remote:request': async ({ deviceId }) => {
      const r = await gateway.request(
        'POST',
        '/remote-sessions/request',
        z.object({ session: remoteSessionSchema }),
        { deviceId },
      );
      return r.ok ? { ok: true, data: r.data.session } : r;
    },
    'remote:join': async ({ sessionId }) => {
      const r = await gateway.request(
        'POST',
        `/remote-sessions/${enc(sessionId)}/join`,
        remoteConnectionSchema,
      );
      return r.ok ? { ok: true, data: { ...r.data, iceTransportPolicy: forceRelay ? 'relay' : 'all' } } : r;
    },
    'remote:terminate': async ({ sessionId }) => {
      const r = await gateway.request('POST', `/remote-sessions/${enc(sessionId)}/terminate`, nothing);
      return r.ok ? { ok: true, data: null } : r;
    },
    'remote:get': async ({ sessionId }) => {
      const r = await gateway.request(
        'GET',
        `/remote-sessions/${enc(sessionId)}`,
        z.object({ session: remoteSessionSchema }),
      );
      return r.ok ? { ok: true, data: r.data.session } : r;
    },
    'remote:hide': async ({ sessionId }) => {
      const r = await gateway.request('DELETE', `/remote-sessions/${enc(sessionId)}`, nothing);
      return r.ok ? { ok: true, data: null } : r;
    },
    'remote:clear-history': async () => {
      const r = await gateway.request('DELETE', '/remote-sessions', z.object({ removed: z.number().int() }));
      return r.ok ? { ok: true, data: r.data.removed } : r;
    },
    'remote:trusted': async () => {
      const r = await gateway.request(
        'GET',
        '/remote-sessions/trusted',
        z.object({ people: z.array(trustedPersonSchema) }),
      );
      return r.ok ? { ok: true, data: r.data.people } : r;
    },
    'remote:trust': async ({ userId }) => {
      const r = await gateway.request(
        'PUT',
        `/remote-sessions/trusted/${enc(userId)}`,
        z.object({ people: z.array(trustedPersonSchema) }),
      );
      return r.ok ? { ok: true, data: r.data.people } : r;
    },
    'remote:untrust': async ({ userId }) => {
      const r = await gateway.request(
        'DELETE',
        `/remote-sessions/trusted/${enc(userId)}`,
        z.object({ people: z.array(trustedPersonSchema) }),
      );
      return r.ok ? { ok: true, data: r.data.people } : r;
    },
    'remote:host-input': ({ sessionId, message }) => remoteHost.handleInput(sessionId, message),
    'remote:host-stop': async () => {
      await remoteHost.stop();
      return { ok: true, data: null };
    },

    'realtime:get-status': () => ({ connected: realtime.isConnected }),
  };
}
