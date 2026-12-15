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
    if (viewerId !== targetId && !(await this.shareConversation(viewerId, targetId))) return null;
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

  /** Utilisateurs partageant au moins une conversation active avec `userId`. */
  private async watchers(userId: string): Promise<string[]> {
    const rows = await this.prisma.conversationMember.findMany({
      where: {
        leftAt: null,
        userId: { not: userId },
        conversation: { deletedAt: null, members: { some: { userId, leftAt: null } } },
      },
      select: { userId: true },
      distinct: ['userId'],
    });
    return rows.map((r) => r.userId);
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
