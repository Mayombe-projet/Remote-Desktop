import type { RendererEvent } from '@bureau/shared';
import { contextBridge, type IpcRendererEvent, ipcRenderer } from 'electron';
import type { BureauBridge } from './api';

const invoke = (channel: string, payload?: unknown): Promise<never> =>
  ipcRenderer.invoke('bureau:invoke', channel, payload) as Promise<never>;

// Fonctions dédiées par canal : le renderer ne peut pas choisir un canal arbitraire.
const bridge: BureauBridge = {
  app: {
    getInfo: () => invoke('app:get-info'),
    updateState: () => invoke('app:update-state'),
    checkForUpdate: () => invoke('app:update-check'),
    installUpdate: () => invoke('app:update-install'),
    setContext: (section, conversationId) => invoke('app:set-context', { section, conversationId }),
    setBadge: (count, overlay, scale) => invoke('app:set-badge', { count, overlay, scale }),
  },
  settings: {
    get: () => invoke('settings:get'),
    update: (patch) => invoke('settings:update', patch),
    reset: () => invoke('settings:reset'),
  },
  notifications: {
    mute: (conversationId, muted) => invoke('notifications:mute', { conversationId, muted }),
    test: () => invoke('notifications:test'),
  },
  theme: { set: (mode) => invoke('theme:set', { mode }) },
  auth: {
    register: (input) => invoke('auth:register', input),
    login: (identifier, password) => invoke('auth:login', { identifier, password }),
    restore: () => invoke('auth:restore'),
    logout: () => invoke('auth:logout'),
    forgotPassword: (email) => invoke('auth:forgot-password', { email }),
    resetPassword: (token, password) => invoke('auth:reset-password', { token, password }),
    changePassword: (currentPassword, newPassword) =>
      invoke('auth:change-password', { currentPassword, newPassword }),
    resendVerification: () => invoke('auth:resend-verification'),
    verifyMfa: (method, code) => invoke('auth:mfa-verify', { method, code }),
    sendMfaEmail: () => invoke('auth:mfa-send-email'),
  },
  mfa: {
    status: () => invoke('mfa:status'),
    totpSetup: (password) => invoke('mfa:totp-setup', { password }),
    totpEnable: (code) => invoke('mfa:totp-enable', { code }),
    totpDisable: (password) => invoke('mfa:totp-disable', { password }),
    emailSetup: (password) => invoke('mfa:email-setup', { password }),
    emailEnable: (code) => invoke('mfa:email-enable', { code }),
    emailDisable: (password) => invoke('mfa:email-disable', { password }),
    recoveryCodes: (password) => invoke('mfa:recovery-codes', { password }),
  },
  users: {
    getMe: () => invoke('users:get-me'),
    search: (q) => invoke('users:search', { q }),
    onlineContacts: () => invoke('users:online-contacts'),
    updateMe: (changes) => invoke('users:update-me', changes),
    setAvatar: (upload) => invoke('users:set-avatar', upload),
    removeAvatar: () => invoke('users:remove-avatar'),
    getAvatar: (userId, avatarId) => invoke('users:get-avatar', { userId, avatarId }),
  },
  conversations: {
    list: () => invoke('conversations:list'),
    get: (conversationId) => invoke('conversations:get', { conversationId }),
    create: (input) => invoke('conversations:create', input),
    update: (conversationId, changes) => invoke('conversations:update', { conversationId, changes }),
    remove: (conversationId) => invoke('conversations:delete', { conversationId }),
    addMembers: (conversationId, userIds) => invoke('conversations:add-members', { conversationId, userIds }),
    removeMember: (conversationId, userId) =>
      invoke('conversations:remove-member', { conversationId, userId }),
    setRole: (conversationId, userId, role) =>
      invoke('conversations:set-role', { conversationId, userId, role }),
  },
  messages: {
    list: (conversationId, before) =>
      invoke('messages:list', { conversationId, ...(before ? { before } : {}) }),
    send: (conversationId, message) => invoke('messages:send', { conversationId, ...message }),
    edit: (messageId, body) => invoke('messages:edit', { messageId, body }),
    remove: (messageId) => invoke('messages:delete', { messageId }),
    react: (messageId, emoji, add) => invoke('messages:react', { messageId, emoji, add }),
    markRead: (conversationId, messageId) => invoke('messages:mark-read', { conversationId, messageId }),
  },
  files: {
    list: (scope) => invoke('files:list', { scope }),
    pickAndUpload: () => invoke('files:pick-and-upload'),
    uploadVoice: (data) => invoke('files:upload-voice', { data }),
    audio: (fileId) => invoke('files:audio', { fileId }),
    cancelTransfer: (transferId) => invoke('files:cancel-transfer', { transferId }),
    download: (fileId) => invoke('files:download', { fileId }),
    reveal: (transferId) => invoke('files:reveal', { transferId }),
    preview: (fileId) => invoke('files:preview', { fileId }),
    rename: (fileId, displayName) => invoke('files:rename', { fileId, displayName }),
    remove: (fileId) => invoke('files:delete', { fileId }),
    permissions: (fileId) => invoke('files:permissions', { fileId }),
    share: (fileId, target) => invoke('files:share', { fileId, ...target }),
    unshare: (fileId, permissionId) => invoke('files:unshare', { fileId, permissionId }),
    trusted: () => invoke('files:trusted'),
    trust: (userId) => invoke('files:trust', { userId }),
    untrust: (userId) => invoke('files:untrust', { userId }),
  },
  clipboard: { writeText: (text) => invoke('clipboard:write-text', { text }) },
  calls: {
    start: (conversationId, type) => invoke('calls:start', { conversationId, type }),
    join: (callId) => invoke('calls:join', { callId }),
    reject: (callId) => invoke('calls:reject', { callId }),
    leave: (callId) => invoke('calls:leave', { callId }),
    end: (callId) => invoke('calls:end', { callId }),
    get: (callId) => invoke('calls:get', { callId }),
    history: () => invoke('calls:history'),
    ongoing: () => invoke('calls:ongoing'),
    setMediaState: (callId, media) => invoke('calls:media-state', { callId, media }),
    recordingStart: (callId, title) => invoke('calls:recording-start', { callId, title }),
    recordingChunk: (recordingId, data) => invoke('calls:recording-chunk', { recordingId, data }),
    recordingStop: (recordingId) => invoke('calls:recording-stop', { recordingId }),
    recordingReveal: (recordingId) => invoke('calls:recording-reveal', { recordingId }),
  },
  recordings: {
    list: () => invoke('recordings:list', undefined),
    reveal: (name) => invoke('recordings:reveal', { name }),
    trash: (name) => invoke('recordings:trash', { name }),
    openFolder: () => invoke('recordings:open-folder', undefined),
  },
  screen: {
    listSources: () => invoke('screen:list-sources'),
    selectSource: (sourceId) => invoke('screen:select-source', { sourceId }),
  },
  remote: {
    devices: () => invoke('remote:devices'),
    history: () => invoke('remote:history'),
    request: (deviceId) => invoke('remote:request', { deviceId }),
    join: (sessionId) => invoke('remote:join', { sessionId }),
    terminate: (sessionId) => invoke('remote:terminate', { sessionId }),
    get: (sessionId) => invoke('remote:get', { sessionId }),
    hide: (sessionId) => invoke('remote:hide', { sessionId }),
    clearHistory: () => invoke('remote:clear-history'),
    trusted: () => invoke('remote:trusted'),
    trust: (userId) => invoke('remote:trust', { userId }),
    untrust: (userId) => invoke('remote:untrust', { userId }),
    hostInput: (sessionId, message) => invoke('remote:host-input', { sessionId, message }),
    hostStop: () => invoke('remote:host-stop'),
  },
  typing: { set: (conversationId, typing) => invoke('typing:set', { conversationId, typing }) },
  devices: {
    list: () => invoke('devices:list'),
    update: (deviceId, changes) => invoke('devices:update', { deviceId, changes }),
    revoke: (deviceId) => invoke('devices:revoke', { deviceId }),
  },
  sessions: {
    list: () => invoke('sessions:list'),
    revoke: (sessionId) => invoke('sessions:revoke', { sessionId }),
    revokeAll: () => invoke('sessions:revoke-all'),
  },
  realtime: { getStatus: () => invoke('realtime:get-status') },
  events: {
    subscribe(listener) {
      // L'objet IpcRendererEvent (qui donne accès à l'émetteur) n'est jamais transmis au renderer.
      const handler = (_e: IpcRendererEvent, event: RendererEvent) => listener(event);
      ipcRenderer.on('bureau:event', handler);
      return () => ipcRenderer.removeListener('bureau:event', handler);
    },
  },
};

contextBridge.exposeInMainWorld('bureau', bridge);
