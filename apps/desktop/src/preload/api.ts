import type {
  CreateConversationInput,
  DeviceUpdateInput,
  Reaction,
  SendMessageInput,
  UpdateConversationInput,
  IpcResponse,
  RegisterInput,
  RendererEvent,
  UpdateProfileInput,
  MfaMethod,
  AvatarUpload,
  AppSection,
  AppSettingsPatch,
} from '@bureau/shared';

/**
 * API exposée au renderer sous `window.bureau`. Aucune primitive Node/Electron et aucun jeton
 * d'authentification ne sont exposés : chaque fonction correspond à une opération métier précise.
 */
export interface BureauBridge {
  app: {
    getInfo(): Promise<IpcResponse<'app:get-info'>>;
    updateState(): Promise<IpcResponse<'app:update-state'>>;
    checkForUpdate(): Promise<IpcResponse<'app:update-check'>>;
    installUpdate(): Promise<IpcResponse<'app:update-install'>>;
    /** Section et conversation affichées (évite les notifications pour ce qui est déjà visible). */
    setContext(section: AppSection, conversationId: string | null): Promise<IpcResponse<'app:set-context'>>;
    /** Pastille des non-lus sur l'icône (overlay : PNG en data URL, Windows). */
    setBadge(count: number, overlay: string | null, scale?: number): Promise<IpcResponse<'app:set-badge'>>;
  };
  settings: {
    get(): Promise<IpcResponse<'settings:get'>>;
    update(patch: AppSettingsPatch): Promise<IpcResponse<'settings:update'>>;
    reset(): Promise<IpcResponse<'settings:reset'>>;
  };
  notifications: {
    mute(conversationId: string, muted: boolean): Promise<IpcResponse<'notifications:mute'>>;
    test(): Promise<IpcResponse<'notifications:test'>>;
  };
  theme: {
    set(mode: 'light' | 'dark' | 'system'): Promise<IpcResponse<'theme:set'>>;
  };
  auth: {
    register(input: RegisterInput): Promise<IpcResponse<'auth:register'>>;
    login(identifier: string, password: string): Promise<IpcResponse<'auth:login'>>;
    restore(): Promise<IpcResponse<'auth:restore'>>;
    logout(): Promise<IpcResponse<'auth:logout'>>;
    forgotPassword(email: string): Promise<IpcResponse<'auth:forgot-password'>>;
    resetPassword(token: string, password: string): Promise<IpcResponse<'auth:reset-password'>>;
    /** Depuis le profil : ancien mot de passe exigé ; les autres appareils sont déconnectés. */
    changePassword(
      currentPassword: string,
      newPassword: string,
    ): Promise<IpcResponse<'auth:change-password'>>;
    resendVerification(): Promise<IpcResponse<'auth:resend-verification'>>;
    verifyMfa(method: MfaMethod, code: string): Promise<IpcResponse<'auth:mfa-verify'>>;
    sendMfaEmail(): Promise<IpcResponse<'auth:mfa-send-email'>>;
  };
  mfa: {
    status(): Promise<IpcResponse<'mfa:status'>>;
    totpSetup(password: string): Promise<IpcResponse<'mfa:totp-setup'>>;
    totpEnable(code: string): Promise<IpcResponse<'mfa:totp-enable'>>;
    totpDisable(password: string): Promise<IpcResponse<'mfa:totp-disable'>>;
    emailSetup(password: string): Promise<IpcResponse<'mfa:email-setup'>>;
    emailEnable(code: string): Promise<IpcResponse<'mfa:email-enable'>>;
    emailDisable(password: string): Promise<IpcResponse<'mfa:email-disable'>>;
    recoveryCodes(password: string): Promise<IpcResponse<'mfa:recovery-codes'>>;
  };
  users: {
    getMe(): Promise<IpcResponse<'users:get-me'>>;
    search(q: string): Promise<IpcResponse<'users:search'>>;
    onlineContacts(): Promise<IpcResponse<'users:online-contacts'>>;
    updateMe(changes: UpdateProfileInput): Promise<IpcResponse<'users:update-me'>>;
    setAvatar(upload: AvatarUpload): Promise<IpcResponse<'users:set-avatar'>>;
    removeAvatar(): Promise<IpcResponse<'users:remove-avatar'>>;
    getAvatar(userId: string, avatarId: string): Promise<IpcResponse<'users:get-avatar'>>;
  };
  conversations: {
    list(): Promise<IpcResponse<'conversations:list'>>;
    get(conversationId: string): Promise<IpcResponse<'conversations:get'>>;
    create(input: CreateConversationInput): Promise<IpcResponse<'conversations:create'>>;
    update(
      conversationId: string,
      changes: UpdateConversationInput,
    ): Promise<IpcResponse<'conversations:update'>>;
    remove(conversationId: string): Promise<IpcResponse<'conversations:delete'>>;
    addMembers(conversationId: string, userIds: string[]): Promise<IpcResponse<'conversations:add-members'>>;
    /** Retire un membre, ou quitte le groupe si `userId` est l'utilisateur courant. */
    removeMember(conversationId: string, userId: string): Promise<IpcResponse<'conversations:remove-member'>>;
    setRole(
      conversationId: string,
      userId: string,
      role: 'ADMIN' | 'MEMBER',
    ): Promise<IpcResponse<'conversations:set-role'>>;
  };
  messages: {
    list(conversationId: string, before?: string): Promise<IpcResponse<'messages:list'>>;
    send(conversationId: string, message: SendMessageInput): Promise<IpcResponse<'messages:send'>>;
    edit(messageId: string, body: string): Promise<IpcResponse<'messages:edit'>>;
    remove(messageId: string): Promise<IpcResponse<'messages:delete'>>;
    react(messageId: string, emoji: Reaction, add: boolean): Promise<IpcResponse<'messages:react'>>;
    markRead(conversationId: string, messageId: string): Promise<IpcResponse<'messages:mark-read'>>;
  };
  files: {
    list(scope: 'mine' | 'shared'): Promise<IpcResponse<'files:list'>>;
    /** Ouvre la boîte de dialogue native puis envoie le fichier choisi. */
    pickAndUpload(): Promise<IpcResponse<'files:pick-and-upload'>>;
    /** Dépose une note vocale enregistrée dans l'application. */
    uploadVoice(data: Uint8Array): Promise<IpcResponse<'files:upload-voice'>>;
    /** Octets d'une note vocale pour la lire dans le fil. */
    audio(fileId: string): Promise<IpcResponse<'files:audio'>>;
    cancelTransfer(transferId: string): Promise<IpcResponse<'files:cancel-transfer'>>;
    download(fileId: string): Promise<IpcResponse<'files:download'>>;
    reveal(transferId: string): Promise<IpcResponse<'files:reveal'>>;
    preview(fileId: string): Promise<IpcResponse<'files:preview'>>;
    rename(fileId: string, displayName: string): Promise<IpcResponse<'files:rename'>>;
    remove(fileId: string): Promise<IpcResponse<'files:delete'>>;
    permissions(fileId: string): Promise<IpcResponse<'files:permissions'>>;
    share(
      fileId: string,
      target: { userId: string } | { conversationId: string },
    ): Promise<IpcResponse<'files:share'>>;
    unshare(fileId: string, permissionId: string): Promise<IpcResponse<'files:unshare'>>;
    /** Personnes de confiance pour mes fichiers (seules destinataires d'un partage direct). */
    trusted(): Promise<IpcResponse<'files:trusted'>>;
    trust(userId: string): Promise<IpcResponse<'files:trust'>>;
    untrust(userId: string): Promise<IpcResponse<'files:untrust'>>;
  };
  clipboard: {
    writeText(text: string): Promise<IpcResponse<'clipboard:write-text'>>;
  };
  calls: {
    start(conversationId: string, type: 'AUDIO' | 'VIDEO'): Promise<IpcResponse<'calls:start'>>;
    join(callId: string): Promise<IpcResponse<'calls:join'>>;
    reject(callId: string): Promise<IpcResponse<'calls:reject'>>;
    leave(callId: string): Promise<IpcResponse<'calls:leave'>>;
    end(callId: string): Promise<IpcResponse<'calls:end'>>;
    get(callId: string): Promise<IpcResponse<'calls:get'>>;
    history(): Promise<IpcResponse<'calls:history'>>;
    /** Appels en cours dans mes conversations (pour les rejoindre). */
    ongoing(): Promise<IpcResponse<'calls:ongoing'>>;
    /** Enregistrement local de l'appel (fichier dans Documents/Mosika-Desk/Enregistrements). */
    recordingStart(callId: string, title: string): Promise<IpcResponse<'calls:recording-start'>>;
    recordingChunk(recordingId: string, data: Uint8Array): Promise<IpcResponse<'calls:recording-chunk'>>;
    recordingStop(recordingId: string): Promise<IpcResponse<'calls:recording-stop'>>;
    recordingReveal(recordingId: string): Promise<IpcResponse<'calls:recording-reveal'>>;
    setMediaState(
      callId: string,
      media: { audio: boolean; video: boolean; screen: boolean; recording?: boolean },
    ): Promise<IpcResponse<'calls:media-state'>>;
  };
  /** Enregistrements d'appels présents sur cet ordinateur. */
  recordings: {
    list(): Promise<IpcResponse<'recordings:list'>>;
    reveal(name: string): Promise<IpcResponse<'recordings:reveal'>>;
    trash(name: string): Promise<IpcResponse<'recordings:trash'>>;
    openFolder(): Promise<IpcResponse<'recordings:open-folder'>>;
  };
  screen: {
    listSources(): Promise<IpcResponse<'screen:list-sources'>>;
    selectSource(sourceId: string): Promise<IpcResponse<'screen:select-source'>>;
  };
  remote: {
    devices(): Promise<IpcResponse<'remote:devices'>>;
    history(): Promise<IpcResponse<'remote:history'>>;
    request(deviceId: string): Promise<IpcResponse<'remote:request'>>;
    join(sessionId: string): Promise<IpcResponse<'remote:join'>>;
    terminate(sessionId: string): Promise<IpcResponse<'remote:terminate'>>;
    get(sessionId: string): Promise<IpcResponse<'remote:get'>>;
    /** Retire une session terminée de mon historique (l'autre partie garde le sien). */
    hide(sessionId: string): Promise<IpcResponse<'remote:hide'>>;
    /** Vide mon historique ; renvoie le nombre de sessions retirées. */
    clearHistory(): Promise<IpcResponse<'remote:clear-history'>>;
    /** Personnes autorisées à demander le contrôle de mes ordinateurs. */
    trusted(): Promise<IpcResponse<'remote:trusted'>>;
    trust(userId: string): Promise<IpcResponse<'remote:trust'>>;
    untrust(userId: string): Promise<IpcResponse<'remote:untrust'>>;
    /** Ordinateur contrôlé : message reçu du contrôleur, validé par le processus principal. */
    hostInput(sessionId: string, message: string): Promise<IpcResponse<'remote:host-input'>>;
    hostStop(): Promise<IpcResponse<'remote:host-stop'>>;
  };
  typing: {
    set(conversationId: string, typing: boolean): Promise<IpcResponse<'typing:set'>>;
  };
  devices: {
    list(): Promise<IpcResponse<'devices:list'>>;
    update(deviceId: string, changes: DeviceUpdateInput): Promise<IpcResponse<'devices:update'>>;
    revoke(deviceId: string): Promise<IpcResponse<'devices:revoke'>>;
  };
  sessions: {
    list(): Promise<IpcResponse<'sessions:list'>>;
    revoke(sessionId: string): Promise<IpcResponse<'sessions:revoke'>>;
    revokeAll(): Promise<IpcResponse<'sessions:revoke-all'>>;
  };
  realtime: {
    getStatus(): Promise<IpcResponse<'realtime:get-status'>>;
  };
  /** Abonnement aux événements poussés par le processus principal. Renvoie la fonction de désabonnement. */
  events: {
    subscribe(listener: (event: RendererEvent) => void): () => void;
  };
}
