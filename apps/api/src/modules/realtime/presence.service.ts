import { EventEmitter } from 'node:events';
import { type PresenceStatus, type PresenceView, SocketEvent } from '@bureau/shared';
import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PresenceRegistry } from './presence-registry';
import { RealtimeServer } from './realtime-server';

type VisibleStatus = Exclude<PresenceStatus, 'INVISIBLE'>;

/**
 * Présence des utilisateurs et des appareils.
 *
 * Confidentialité : la présence d'un utilisateur n'est diffusée qu'aux personnes avec qui il partage
 * une conversation active (et à lui-même). Un utilisateur INVISIBLE apparaît hors ligne.
 * La présence des appareils n'est visible que de leur propriétaire.
 */
@Injectable()
export class PresenceService {
  private readonly registry = new PresenceRegistry();
  /** Mises en ligne / hors ligne d'appareils, pour les modules qui en dépendent (appels). */
  private readonly deviceEvents = new EventEmitter();

  onDeviceChange(listener: (e: { userId: string; deviceKey: string; online: boolean }) => void): () => void {
    this.deviceEvents.on('change', listener);
    return () => this.deviceEvents.off('change', listener);
  }

  isDeviceKeyOnline(userId: string, deviceKey: string): boolean {
    return this.registry.isDeviceOnline(userId, deviceKey);
  }

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RealtimeServer) private readonly realtime: RealtimeServer,
  ) {}

  static deviceKey(deviceId: string | null, sessionId: string): string {
    return deviceId ?? `session:${sessionId}`;
  }

  async connected(
    userId: string,
    deviceId: string | null,
    sessionId: string,
    socketId: string,
  ): Promise<void> {
    const deviceKey = PresenceService.deviceKey(deviceId, sessionId);
    const t = this.registry.add(userId, deviceKey, socketId);
    if (t.deviceBecameOnline) this.deviceEvents.emit('change', { userId, deviceKey, online: true });
    if (t.deviceBecameOnline && deviceId) {
      await this.touchDevice(deviceId);
      this.realtime.toUsers([userId], SocketEvent.DeviceOnline, { deviceId });
    }
    if (t.userBecameOnline) {
      const status = await this.statusOf(userId);
      if (status !== 'INVISIBLE') await this.broadcastOnline(userId, status);
    }
  }

  async disconnected(
    userId: string,
    deviceId: string | null,
    sessionId: string,
    socketId: string,
  ): Promise<void> {
    const deviceKey = PresenceService.deviceKey(deviceId, sessionId);
    const t = this.registry.remove(userId, deviceKey, socketId);
    if (t.deviceBecameOffline) this.deviceEvents.emit('change', { userId, deviceKey, online: false });
    const now = new Date();
    if (t.deviceBecameOffline && deviceId) {
      await this.touchDevice(deviceId, now);
      this.realtime.toUsers([userId], SocketEvent.DeviceOffline, { deviceId, lastSeenAt: now.toISOString() });
    }
    if (t.userBecameOffline) {
      const status = await this.statusOf(userId);
      if (status !== 'INVISIBLE') await this.broadcastOffline(userId, now);
    }
  }

  /** Appelé après un changement de statut : passage en invisible ou retour, ou nouveau statut affiché. */
  async statusChanged(userId: string, previous: PresenceStatus, next: PresenceStatus): Promise<void> {
    if (previous === next || !this.registry.isUserOnline(userId)) return;
    if (next === 'INVISIBLE') await this.broadcastOffline(userId, new Date());
    else await this.broadcastOnline(userId, next);
  }

  isDeviceOnline(userId: string, deviceId: string): boolean {
    return this.registry.isDeviceOnline(userId, deviceId);
  }

  /** Présence de `targetId` telle que `viewerId` est autorisé à la voir (null sinon). */
  async viewFor(viewerId: string, targetId: string): Promise<PresenceView> {
    if (viewerId !== targetId && !(await this.isRelated(viewerId, targetId))) return null;
    const [status, lastSeen] = await Promise.all([this.statusOf(targetId), this.lastSeenAt(targetId)]);
    const online = status !== 'INVISIBLE' && this.registry.isUserOnline(targetId);
    return {
      online,
      status: online ? (status as VisibleStatus) : null,
      lastSeenAt: status === 'INVISIBLE' && viewerId !== targetId ? null : (lastSeen?.toISOString() ?? null),
    };
  }

  // ───────────────────────────── Interne ─────────────────────────────

  private async broadcastOnline(userId: string, status: VisibleStatus): Promise<void> {
    this.realtime.toUsers(await this.watchers(userId), SocketEvent.UserOnline, { userId, status });
  }

  private async broadcastOffline(userId: string, at: Date): Promise<void> {
    this.realtime.toUsers(await this.watchers(userId), SocketEvent.UserOffline, {
      userId,
      lastSeenAt: at.toISOString(),
    });
  }

  /**
   * Personnes autorisées à voir la présence de `userId` (et dont il voit la présence) : celles avec
   * qui il partage une conversation active (privée ou groupe), et celles d'une liste de confiance
   * (bureau à distance ou fichiers), dans un sens comme dans l'autre. Personne d'autre.
   */
  async related(userId: string): Promise<string[]> {
    const [members, remote, files] = await Promise.all([
      this.prisma.conversationMember.findMany({
        where: {
          leftAt: null,
          userId: { not: userId },
          conversation: { deletedAt: null, members: { some: { userId, leftAt: null } } },
        },
        select: { userId: true },
        distinct: ['userId'],
      }),
      this.prisma.remoteTrust.findMany({
        where: { OR: [{ ownerId: userId }, { trustedUserId: userId }] },
        select: { ownerId: true, trustedUserId: true },
      }),
      this.prisma.fileTrust.findMany({
        where: { OR: [{ ownerId: userId }, { trustedUserId: userId }] },
        select: { ownerId: true, trustedUserId: true },
      }),
    ]);
    const ids = new Set(members.map((m) => m.userId));
    for (const t of [...remote, ...files]) ids.add(t.ownerId === userId ? t.trustedUserId : t.ownerId);
    ids.delete(userId);
    return [...ids];
  }

  /** Mes contacts connectés en ce moment (mode « invisible » respecté). */
  async onlineAmong(ids: string[]): Promise<string[]> {
    const online = ids.filter((id) => this.registry.isUserOnline(id));
    if (online.length === 0) return [];
    const hidden = await this.prisma.userProfile.findMany({
      where: { userId: { in: online }, presenceStatus: 'INVISIBLE' },
      select: { userId: true },
    });
    const skip = new Set(hidden.map((h) => h.userId));
    return online.filter((id) => !skip.has(id));
  }

  private async watchers(userId: string): Promise<string[]> {
    return this.related(userId);
  }

  private async isRelated(a: string, b: string): Promise<boolean> {
    if (await this.shareConversation(a, b)) return true;
    const pair = { OR: [{ ownerId: a, trustedUserId: b }, { ownerId: b, trustedUserId: a }] };
    const [remote, files] = await Promise.all([
      this.prisma.remoteTrust.findFirst({ where: pair, select: { ownerId: true } }),
      this.prisma.fileTrust.findFirst({ where: pair, select: { ownerId: true } }),
    ]);
    return remote !== null || files !== null;
  }

  private async shareConversation(a: string, b: string): Promise<boolean> {
    const found = await this.prisma.conversationMember.findFirst({
      where: {
        userId: b,
        leftAt: null,
        conversation: { deletedAt: null, members: { some: { userId: a, leftAt: null } } },
      },
      select: { conversationId: true },
    });
    return found !== null;
  }

  private async statusOf(userId: string): Promise<PresenceStatus> {
    const p = await this.prisma.userProfile.findUnique({
      where: { userId },
      select: { presenceStatus: true },
    });
    return p?.presenceStatus ?? 'AVAILABLE';
  }

  private async lastSeenAt(userId: string): Promise<Date | null> {
    const agg = await this.prisma.device.aggregate({ where: { userId }, _max: { lastSeenAt: true } });
    return agg._max.lastSeenAt;
  }

  private async touchDevice(deviceId: string, at: Date = new Date()): Promise<void> {
    await this.prisma.device.updateMany({ where: { id: deviceId }, data: { lastSeenAt: at } });
  }
}
