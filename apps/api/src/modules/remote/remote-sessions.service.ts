import {
  MAX_TRUSTED_PEOPLE,
  type RemoteConnection,
  type RemoteDevice,
  type RemoteSession,
  type TrustedPerson,
} from '@bureau/shared';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { RequestMeta } from '../../common/request-meta';
import { ENV, type Env } from '../../config/env';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/session-validator';
import { IceService } from '../calls/ice.service';
import { toUserRef, userRefSelect } from '../chat/chat-mapper';
import { PrismaService } from '../prisma/prisma.service';
import { DeviceEvents } from '../realtime/device-events';
import { PresenceService } from '../realtime/presence.service';
import { RealtimeServer } from '../realtime/realtime-server';
import { SocketEvent } from '@bureau/shared';

type TerminationReason =
  | 'host_stopped'
  | 'controller_stopped'
  | 'expired'
  | 'request_expired'
  | 'device_offline'
  | 'revoked'
  | 'trust_revoked';

const deviceSelect = { id: true, name: true, platform: true } as const;

const sessionInclude = {
  hostDevice: { select: { ...deviceSelect, user: { select: userRefSelect } } },
  requestedBy: { select: userRefSelect },
  permission: true,
  participants: {
    select: { role: true, userId: true, deviceId: true, peerId: true, device: { select: deviceSelect } },
  },
} satisfies Prisma.RemoteSessionInclude;

type SessionRow = Prisma.RemoteSessionGetPayload<{ include: typeof sessionInclude }>;

const OPEN = ['PENDING', 'ACTIVE'] as const;

/**
 * Sessions de bureau à distance.
 *
 *  - Une demande ne vise qu'un appareil dont le contrôle à distance a été activé SUR cet appareil, en
 *    ligne, appartenant au demandeur ou à une personne avec qui il partage une conversation.
 *  - Le consentement est donné par le propriétaire, depuis l'appareil contrôlé lui-même ; il fixe la
 *    portée (vue, souris, clavier) et la durée. Une demande sans réponse expire.
 *  - Arrêt immédiat possible des deux côtés ; coupure automatique à l'expiration, si un appareil se
 *    déconnecte, ou si le contrôle à distance est retiré à l'appareil.
 *  - Une seule session ouverte par appareil hôte. Chaque étape est journalisée.
 */
@Injectable()
export class RemoteSessionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('RemoteSessions');
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly graceTimers = new Map<string, NodeJS.Timeout>();
  private readonly unsubscribe: (() => void)[] = [];

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RealtimeServer) private readonly realtime: RealtimeServer,
    @Inject(PresenceService) private readonly presence: PresenceService,
    @Inject(DeviceEvents) private readonly deviceEvents: DeviceEvents,
    @Inject(IceService) private readonly ice: IceService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.unsubscribe.push(
      this.deviceEvents.onRemoteControlRevoked(
        (deviceId) =>
          void this.terminateForDevice(deviceId, 'revoked').catch((err: unknown) =>
            this.logger.error('Fin après révocation', err instanceof Error ? err.stack : err),
          ),
      ),
      this.presence.onDeviceChange((e) => this.onDeviceChange(e)),
    );
    // Sessions restées ouvertes lors d'un arrêt du serveur : aucune connexion ne peut avoir survécu.
    await this.prisma.remoteSession.updateMany({
      where: { status: { in: [...OPEN] } },
      data: { status: 'TERMINATED', endedAt: new Date(), endReason: 'server_restart' },
    });
  }

  onModuleDestroy(): void {
    for (const u of this.unsubscribe) u();
    for (const t of [...this.timers.values(), ...this.graceTimers.values()]) clearTimeout(t);
  }

  // ───────────────────────────── Découverte et lecture ─────────────────────────────

  /**
   * Appareils contrôlables par l'utilisateur : les siens (hors appareil courant) et ceux des personnes
   * qui l'ont ajouté à leurs personnes de confiance, à condition que le contrôle à distance y soit activé.
   */
  async devices(auth: AuthContext): Promise<RemoteDevice[]> {
    const rows = await this.prisma.device.findMany({
      where: {
        ...this.reachableDevices(auth.userId),
        ...(auth.deviceId ? { id: { not: auth.deviceId } } : {}),
      },
      select: { ...deviceSelect, userId: true, user: { select: userRefSelect } },
      orderBy: [{ userId: 'asc' }, { name: 'asc' }],
    });
    return rows.map((d) => ({
      device: { id: d.id, name: d.name, platform: d.platform },
      owner: toUserRef(d.user),
      mine: d.userId === auth.userId,
      online: this.presence.isDeviceOnline(d.userId, d.id),
    }));
  }

  // ───────────────────────────── Personnes de confiance ─────────────────────────────

  async trusted(ownerId: string): Promise<TrustedPerson[]> {
    const rows = await this.prisma.remoteTrust.findMany({
      where: { ownerId, trusted: { status: 'ACTIVE', deletedAt: null } },
      include: { trusted: { select: userRefSelect } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => ({ ...toUserRef(r.trusted), addedAt: r.createdAt.toISOString() }));
  }

  /**
   * Ajoute une personne de confiance. Seulement quelqu'un que l'on connaît déjà dans l'application
   * (conversation active commune) : on ne fait pas confiance à un inconnu tapé au hasard.
   */
  async trust(auth: AuthContext, trustedUserId: string, meta: RequestMeta): Promise<TrustedPerson[]> {
    if (trustedUserId === auth.userId)
      throw new BadRequestException('Vous avez déjà accès à vos ordinateurs');
    const known = await this.prisma.user.findFirst({
      where: {
        id: trustedUserId,
        status: 'ACTIVE',
        deletedAt: null,
        memberships: {
          some: {
            leftAt: null,
            conversation: { deletedAt: null, members: { some: { userId: auth.userId, leftAt: null } } },
          },
        },
      },
      select: { id: true },
    });
    if (!known) throw new NotFoundException('Personne introuvable parmi vos contacts');
    const count = await this.prisma.remoteTrust.count({ where: { ownerId: auth.userId } });
    if (count >= MAX_TRUSTED_PEOPLE) {
      throw new ConflictException(`Au plus ${MAX_TRUSTED_PEOPLE} personnes de confiance`);
    }
    await this.prisma.remoteTrust.upsert({
      where: { ownerId_trustedUserId: { ownerId: auth.userId, trustedUserId } },
      create: { ownerId: auth.userId, trustedUserId },
      update: {},
    });
    await this.audit.log({
      action: 'remote.trust_added',
      actorUserId: auth.userId,
      actorDeviceId: auth.deviceId,
      targetType: 'user',
      targetId: trustedUserId,
      ...meta,
    });
    return this.trusted(auth.userId);
  }

  /** Retire la confiance : les demandes et sessions en cours de cette personne sont aussitôt closes. */
  async untrust(auth: AuthContext, trustedUserId: string, meta: RequestMeta): Promise<TrustedPerson[]> {
    const removed = await this.prisma.remoteTrust.deleteMany({
      where: { ownerId: auth.userId, trustedUserId },
    });
    if (removed.count > 0) {
      const open = await this.prisma.remoteSession.findMany({
        where: {
          requestedByUserId: trustedUserId,
          hostDevice: { userId: auth.userId },
          status: { in: [...OPEN] },
        },
        include: sessionInclude,
      });
      for (const row of open) await this.finish(row, 'trust_revoked', 'TERMINATED', auth.userId);
      await this.audit.log({
        action: 'remote.trust_removed',
        actorUserId: auth.userId,
        actorDeviceId: auth.deviceId,
        targetType: 'user',
        targetId: trustedUserId,
        ...meta,
      });
    }
    return this.trusted(auth.userId);
  }

  /**
   * Retire une session terminée de MON historique ; l'autre partie la garde, et le journal d'audit
   * n'est pas touché. Une session en cours ne se retire pas : il faut d'abord l'arrêter.
   */
  async hide(userId: string, id: string): Promise<void> {
    const row = await this.requireVisible(userId, id);
    if ((OPEN as readonly string[]).includes(row.status)) {
      throw new ConflictException('Arrêtez la session avant de la retirer de l’historique');
    }
    const now = new Date();
    await this.prisma.remoteSession.update({
      where: { id },
      data: {
        ...(row.requestedByUserId === userId ? { hiddenForRequesterAt: now } : {}),
        ...(row.hostDevice.user.id === userId ? { hiddenForHostAt: now } : {}),
      },
    });
  }

  /** Vide MON historique (sessions terminées seulement). Renvoie le nombre de sessions retirées. */
  async clearHistory(userId: string): Promise<number> {
    const now = new Date();
    const closed = { status: { notIn: [...OPEN] } };
    const [asRequester, asHost] = await this.prisma.$transaction([
      this.prisma.remoteSession.updateMany({
        where: { ...closed, requestedByUserId: userId, hiddenForRequesterAt: null },
        data: { hiddenForRequesterAt: now },
      }),
      this.prisma.remoteSession.updateMany({
        where: { ...closed, hostDevice: { userId }, hiddenForHostAt: null },
        data: { hiddenForHostAt: now },
      }),
    ]);
    return asRequester.count + asHost.count;
  }

  async history(userId: string): Promise<RemoteSession[]> {
    const rows = await this.prisma.remoteSession.findMany({
      where: {
        OR: [
          { requestedByUserId: userId, hiddenForRequesterAt: null },
          { hostDevice: { userId }, hiddenForHostAt: null },
        ],
      },
      orderBy: { requestedAt: 'desc' },
      take: 50,
      include: sessionInclude,
    });
    return rows.map((r) => this.toSession(r, userId));
  }

  async get(userId: string, id: string): Promise<RemoteSession> {
    return this.toSession(await this.requireVisible(userId, id), userId);
  }

  // ───────────────────────────── Cycle de vie ─────────────────────────────

  async request(auth: AuthContext, deviceId: string, meta: RequestMeta): Promise<RemoteSession> {
    if (!auth.deviceId) throw new BadRequestException('Appareil non identifié');
    if (deviceId === auth.deviceId)
      throw new BadRequestException('Impossible de contrôler l’appareil que vous utilisez');
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, ...this.reachableDevices(auth.userId) },
      select: { id: true, userId: true },
    });
    if (!device) throw new NotFoundException('Appareil introuvable ou non contrôlable');
    if (!this.presence.isDeviceOnline(device.userId, device.id))
      throw new ConflictException('Cet appareil est hors ligne');
    const open = await this.prisma.remoteSession.findFirst({
      where: { hostDeviceId: deviceId, status: { in: [...OPEN] } },
      select: { id: true },
    });
    if (open) throw new ConflictException('Une session est déjà en cours sur cet appareil');

    const now = new Date();
    const row = await this.prisma.remoteSession.create({
      data: {
        hostDeviceId: deviceId,
        requestedByUserId: auth.userId,
        requestExpiresAt: new Date(now.getTime() + this.env.REMOTE_REQUEST_TTL_SECONDS * 1000),
        participants: {
          create: [
            { role: 'HOST', userId: device.userId, deviceId },
            { role: 'CONTROLLER', userId: auth.userId, deviceId: auth.deviceId },
          ],
        },
      },
      include: sessionInclude,
    });
    await this.event(row.id, auth.userId, 'requested');
    await this.audit.log({
      action: 'remote.requested',
      actorUserId: auth.userId,
      actorDeviceId: auth.deviceId,
      targetType: 'remote_session',
      targetId: row.id,
      metadata: { hostDeviceId: deviceId },
      ...meta,
    });
    this.arm(row.id, this.env.REMOTE_REQUEST_TTL_SECONDS, 'request_expired');
    // La demande n'est présentée QUE sur l'appareil visé.
    this.realtime.toDevices([deviceId], SocketEvent.RemoteRequest, {
      session: this.toSession(row, device.userId),
    });
    return this.toSession(row, auth.userId);
  }

  /** Consentement : uniquement par le propriétaire, depuis l'appareil contrôlé lui-même. */
  async accept(
    auth: AuthContext,
    id: string,
    input: { allowMouse: boolean; allowKeyboard: boolean; durationMinutes: number },
    meta: RequestMeta,
  ): Promise<RemoteConnection> {
    const row = await this.requireHostDevice(auth, id);
    if (row.status !== 'PENDING') throw new ConflictException('Cette demande n’est plus en attente');
    if (row.requestExpiresAt <= new Date()) {
      await this.finish(row, 'request_expired', 'EXPIRED');
      throw new ConflictException('Cette demande a expiré');
    }
    const device = await this.prisma.device.findUniqueOrThrow({
      where: { id: row.hostDeviceId },
      select: { remoteControlEnabled: true, revokedAt: true },
    });
    if (!device.remoteControlEnabled || device.revokedAt)
      throw new ForbiddenException('Le contrôle à distance est désactivé sur cet appareil');

    this.disarm(id);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + input.durationMinutes * 60_000);
    const peer = this.ice.peerConfig();
    await this.prisma.$transaction([
      this.prisma.remoteSessionPermission.create({
        data: {
          sessionId: id,
          allowView: true,
          allowMouse: input.allowMouse,
          allowKeyboard: input.allowKeyboard,
          expiresAt,
        },
      }),
      this.prisma.remoteSession.update({
        where: { id },
        data: { status: 'ACTIVE', respondedAt: now, startedAt: now },
      }),
      this.prisma.remoteSessionParticipant.update({
        where: { sessionId_role: { sessionId: id, role: 'HOST' } },
        data: { peerId: peer.peerId, joinedAt: now },
      }),
    ]);
    await this.event(id, auth.userId, 'accepted', {
      allowMouse: input.allowMouse,
      allowKeyboard: input.allowKeyboard,
      durationMinutes: input.durationMinutes,
    });
    await this.audit.log({
      action: 'remote.accepted',
      actorUserId: auth.userId,
      actorDeviceId: auth.deviceId,
      targetType: 'remote_session',
      targetId: id,
      metadata: input,
      ...meta,
    });
    this.arm(id, input.durationMinutes * 60, 'expired');

    const updated = await this.load(id);
    const controller = this.participant(updated, 'CONTROLLER');
    this.realtime.toDevices([controller.deviceId], SocketEvent.RemoteAccepted, {
      session: this.toSession(updated, controller.userId),
    });
    return {
      session: this.toSession(updated, auth.userId),
      peer,
      iceServers: this.ice.iceServers(auth.userId),
      remotePeerId: controller.peerId,
    };
  }

  async reject(auth: AuthContext, id: string, meta: RequestMeta): Promise<void> {
    const row = await this.requireHostDevice(auth, id);
    if (row.status !== 'PENDING') throw new ConflictException('Cette demande n’est plus en attente');
    this.disarm(id);
    await this.prisma.remoteSession.update({
      where: { id },
      data: { status: 'REJECTED', respondedAt: new Date(), endedAt: new Date(), endReason: 'rejected' },
    });
    await this.event(id, auth.userId, 'rejected');
    await this.audit.log({
      action: 'remote.rejected',
      actorUserId: auth.userId,
      actorDeviceId: auth.deviceId,
      targetType: 'remote_session',
      targetId: id,
      ...meta,
    });
    this.realtime.toDevices([this.participant(row, 'CONTROLLER').deviceId], SocketEvent.RemoteRejected, {
      sessionId: id,
    });
  }

  /** Le contrôleur rejoint une session acceptée, depuis l'appareil qui a fait la demande. */
  async join(auth: AuthContext, id: string): Promise<RemoteConnection> {
    const row = await this.requireVisible(auth.userId, id);
    const controller = this.participant(row, 'CONTROLLER');
    if (controller.userId !== auth.userId || controller.deviceId !== auth.deviceId) {
      throw new ForbiddenException('Seul l’appareil qui a fait la demande peut se connecter');
    }
    if (row.status !== 'ACTIVE') throw new ConflictException('Cette session n’est pas active');
    const peer = this.ice.peerConfig();
    await this.prisma.remoteSessionParticipant.update({
      where: { sessionId_role: { sessionId: id, role: 'CONTROLLER' } },
      data: { peerId: peer.peerId, joinedAt: new Date() },
    });
    await this.event(id, auth.userId, 'controller_joined');
    const updated = await this.load(id);
    const host = this.participant(updated, 'HOST');
    this.realtime.toDevices([host.deviceId], SocketEvent.RemoteControllerReady, {
      sessionId: id,
      peerId: peer.peerId,
    });
    return {
      session: this.toSession(updated, auth.userId),
      peer,
      iceServers: this.ice.iceServers(auth.userId),
      remotePeerId: host.peerId,
    };
  }

  /** Arrêt immédiat, par le propriétaire (depuis n'importe lequel de ses appareils) ou le contrôleur. */
  async terminate(auth: AuthContext, id: string, meta: RequestMeta): Promise<void> {
    const row = await this.requireVisible(auth.userId, id);
    if (!OPEN.includes(row.status as never)) return;
    const byHost = row.hostDevice.user.id === auth.userId;
    await this.audit.log({
      action: 'remote.terminated',
      actorUserId: auth.userId,
      actorDeviceId: auth.deviceId,
      targetType: 'remote_session',
      targetId: id,
      ...meta,
    });
    await this.finish(row, byHost ? 'host_stopped' : 'controller_stopped', 'TERMINATED', auth.userId);
  }

  // ───────────────────────────── Interne ─────────────────────────────

  private async finish(
    row: SessionRow,
    reason: TerminationReason,
    status: 'TERMINATED' | 'EXPIRED',
    actorId: string | null = null,
  ): Promise<void> {
    this.disarm(row.id);
    const now = new Date();
    const done = await this.prisma.remoteSession.updateMany({
      where: { id: row.id, status: { in: [...OPEN] } },
      data: { status, endedAt: now, endReason: reason },
    });
    if (done.count === 0) return; // déjà terminée
    await this.prisma.remoteSessionParticipant.updateMany({
      where: { sessionId: row.id, leftAt: null, joinedAt: { not: null } },
      data: { leftAt: now },
    });
    await this.event(row.id, actorId, `terminated:${reason}`);
    this.realtime.toDevices(
      row.participants.map((p) => p.deviceId),
      SocketEvent.RemoteTerminated,
      { sessionId: row.id, reason },
    );
  }

  private async terminateForDevice(deviceId: string, reason: TerminationReason): Promise<void> {
    const rows = await this.prisma.remoteSession.findMany({
      where: { status: { in: [...OPEN] }, participants: { some: { deviceId } } },
      include: sessionInclude,
    });
    for (const row of rows)
      await this.finish(row, reason, row.status === 'PENDING' ? 'EXPIRED' : 'TERMINATED');
  }

  /** Appareil hors ligne : la session est coupée après un délai de grâce, sauf s'il revient. */
  private onDeviceChange(e: { userId: string; deviceKey: string; online: boolean }): void {
    if (e.deviceKey.startsWith('session:')) return;
    const existing = this.graceTimers.get(e.deviceKey);
    if (e.online) {
      if (existing) clearTimeout(existing);
      this.graceTimers.delete(e.deviceKey);
      return;
    }
    if (existing) return;
    const timer = setTimeout(() => {
      this.graceTimers.delete(e.deviceKey);
      if (this.presence.isDeviceKeyOnline(e.userId, e.deviceKey)) return;
      void this.terminateForDevice(e.deviceKey, 'device_offline').catch((err: unknown) =>
        this.logger.error('Coupure après déconnexion', err instanceof Error ? err.stack : err),
      );
    }, this.env.REMOTE_DISCONNECT_GRACE_SECONDS * 1000);
    timer.unref();
    this.graceTimers.set(e.deviceKey, timer);
  }

  private arm(id: string, seconds: number, reason: 'expired' | 'request_expired'): void {
    this.disarm(id);
    const timer = setTimeout(() => {
      this.timers.delete(id);
      void this.load(id)
        .then((row) =>
          OPEN.includes(row.status as never)
            ? this.finish(row, reason, reason === 'request_expired' ? 'EXPIRED' : 'TERMINATED')
            : undefined,
        )
        .catch((err: unknown) =>
          this.logger.error('Expiration de session', err instanceof Error ? err.stack : err),
        );
    }, seconds * 1000);
    timer.unref();
    this.timers.set(id, timer);
  }

  private disarm(id: string): void {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
  }

  /**
   * Appareils accessibles : les miens, ou ceux d'une personne qui m'a explicitement ajouté à ses
   * personnes de confiance ; contrôle activé sur l'appareil. Partager une conversation ne suffit pas.
   */
  private reachableDevices(userId: string): Prisma.DeviceWhereInput {
    return {
      remoteControlEnabled: true,
      revokedAt: null,
      user: { status: 'ACTIVE', deletedAt: null },
      OR: [{ userId }, { user: { remoteTrustsGiven: { some: { trustedUserId: userId } } } }],
    };
  }

  private load(id: string): Promise<SessionRow> {
    return this.prisma.remoteSession.findUniqueOrThrow({ where: { id }, include: sessionInclude });
  }

  private async requireVisible(userId: string, id: string): Promise<SessionRow> {
    const row = await this.prisma.remoteSession.findUnique({ where: { id }, include: sessionInclude });
    if (!row || (row.requestedByUserId !== userId && row.hostDevice.user.id !== userId)) {
      throw new NotFoundException('Session introuvable');
    }
    return row;
  }

  private async requireHostDevice(auth: AuthContext, id: string): Promise<SessionRow> {
    const row = await this.requireVisible(auth.userId, id);
    if (row.hostDevice.user.id !== auth.userId) throw new NotFoundException('Session introuvable');
    if (auth.deviceId !== row.hostDeviceId) {
      throw new ForbiddenException('La réponse doit être donnée depuis l’appareil contrôlé');
    }
    return row;
  }

  private participant(row: SessionRow, role: 'HOST' | 'CONTROLLER') {
    const p = row.participants.find((x) => x.role === role);
    if (!p) throw new Error(`participant ${role} manquant`);
    return p;
  }

  private toSession(row: SessionRow, viewerId: string): RemoteSession {
    const controller = row.participants.find((p) => p.role === 'CONTROLLER');
    return {
      id: row.id,
      status: row.status,
      host: {
        user: toUserRef(row.hostDevice.user),
        device: { id: row.hostDevice.id, name: row.hostDevice.name, platform: row.hostDevice.platform },
      },
      controller: { user: toUserRef(row.requestedBy), device: controller?.device ?? null },
      myRole: row.hostDevice.user.id === viewerId ? 'HOST' : 'CONTROLLER',
      permissions: row.permission
        ? {
            allowView: row.permission.allowView,
            allowMouse: row.permission.allowMouse,
            allowKeyboard: row.permission.allowKeyboard,
            expiresAt: row.permission.expiresAt.toISOString(),
          }
        : null,
      requestedAt: row.requestedAt.toISOString(),
      requestExpiresAt: row.requestExpiresAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      endedAt: row.endedAt?.toISOString() ?? null,
      endReason: row.endReason,
    };
  }

  private async event(
    sessionId: string,
    actorUserId: string | null,
    type: string,
    payload?: Prisma.InputJsonValue,
  ) {
    await this.prisma.remoteSessionEvent.create({
      data: { sessionId, actorUserId, type, ...(payload !== undefined ? { payload } : {}) },
    });
  }
}
