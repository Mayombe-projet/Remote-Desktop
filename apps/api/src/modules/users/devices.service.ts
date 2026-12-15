import { type DeviceSummary, type deviceUpdateSchema, SocketEvent } from '@bureau/shared';
import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { z } from 'zod';
import type { RequestMeta } from '../../common/request-meta';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import type { AuthContext } from '../auth/session-validator';
import { PrismaService } from '../prisma/prisma.service';
import { DeviceEvents } from '../realtime/device-events';
import { PresenceService } from '../realtime/presence.service';
import { RealtimeServer } from '../realtime/realtime-server';

type DeviceUpdate = z.output<typeof deviceUpdateSchema>;

const deviceSelect = {
  id: true,
  name: true,
  platform: true,
  osVersion: true,
  appVersion: true,
  remoteControlEnabled: true,
  lastSeenAt: true,
  createdAt: true,
} as const;

/**
 * Appareils de l'utilisateur. L'enregistrement se fait à la connexion (POST /auth/login) : un appareil
 * n'existe que rattaché à une session authentifiée par mot de passe.
 */
@Injectable()
export class DevicesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PresenceService) private readonly presence: PresenceService,
    @Inject(RealtimeServer) private readonly realtime: RealtimeServer,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(DeviceEvents) private readonly deviceEvents: DeviceEvents,
  ) {}

  async list(auth: AuthContext): Promise<DeviceSummary[]> {
    const devices = await this.prisma.device.findMany({
      where: { userId: auth.userId, revokedAt: null },
      orderBy: [{ lastSeenAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      select: deviceSelect,
    });
    return devices.map((d) => ({
      ...d,
      online: this.presence.isDeviceOnline(auth.userId, d.id),
      current: d.id === auth.deviceId,
      lastSeenAt: d.lastSeenAt?.toISOString() ?? null,
      createdAt: d.createdAt.toISOString(),
    }));
  }

  async update(
    auth: AuthContext,
    deviceId: string,
    data: DeviceUpdate,
    meta: RequestMeta,
  ): Promise<DeviceSummary> {
    const device = await this.findOwned(auth.userId, deviceId);

    if (data.remoteControlEnabled === true && !device.remoteControlEnabled) {
      // Rendre un ordinateur pilotable exige d'agir depuis cet ordinateur : une session ouverte
      // ailleurs (éventuellement volée) ne peut pas l'activer à distance.
      if (deviceId !== auth.deviceId) {
        throw new ForbiddenException(
          'Le contrôle à distance ne peut être activé que depuis l’appareil concerné',
        );
      }
      const user = await this.prisma.user.findUniqueOrThrow({
        where: { id: auth.userId },
        select: { emailVerifiedAt: true },
      });
      if (!user.emailVerifiedAt) {
        throw new ForbiddenException('Vérifiez votre adresse e-mail avant d’activer le contrôle à distance');
      }
    }

    await this.prisma.device.update({
      where: { id: deviceId },
      data: {
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.remoteControlEnabled !== undefined
          ? { remoteControlEnabled: data.remoteControlEnabled }
          : {}),
      },
    });

    const toggled =
      data.remoteControlEnabled !== undefined && data.remoteControlEnabled !== device.remoteControlEnabled;
    // Contrôle à distance retiré : toute session en cours sur cet appareil est coupée immédiatement.
    if (data.remoteControlEnabled === false) this.deviceEvents.remoteControlRevoked(deviceId);
    await this.audit.log({
      action: toggled
        ? data.remoteControlEnabled
          ? 'device.remote_control_enabled'
          : 'device.remote_control_disabled'
        : 'device.updated',
      actorUserId: auth.userId,
      actorDeviceId: auth.deviceId,
      targetType: 'device',
      targetId: deviceId,
      ...meta,
    });
    this.realtime.toUsers([auth.userId], SocketEvent.DeviceChanged, { deviceId });

    const updated = (await this.list(auth)).find((d) => d.id === deviceId);
    if (!updated) throw new NotFoundException('Appareil introuvable');
    return updated;
  }

  /** Dissocie un appareil : ses sessions sont révoquées et ses connexions coupées immédiatement. */
  async revoke(auth: AuthContext, deviceId: string, meta: RequestMeta): Promise<void> {
    await this.findOwned(auth.userId, deviceId);
    await this.prisma.device.update({
      where: { id: deviceId },
      data: { revokedAt: new Date(), remoteControlEnabled: false },
    });
    this.deviceEvents.remoteControlRevoked(deviceId);
    const sessions = await this.prisma.userSession.findMany({
      where: { deviceId, revokedAt: null },
      select: { id: true },
    });
    await this.auth.revokeSessions(
      sessions.map((s) => s.id),
      'device_revoked',
    );
    await this.audit.log({
      action: 'device.revoked',
      actorUserId: auth.userId,
      actorDeviceId: auth.deviceId,
      targetType: 'device',
      targetId: deviceId,
      metadata: { sessions: sessions.length },
      ...meta,
    });
    this.realtime.toUsers([auth.userId], SocketEvent.DeviceChanged, { deviceId });
  }

  /** 404 identique pour un appareil inexistant, révoqué ou appartenant à quelqu'un d'autre. */
  private async findOwned(userId: string, deviceId: string) {
    const device = await this.prisma.device.findFirst({
      where: { id: deviceId, userId, revokedAt: null },
      select: { id: true, remoteControlEnabled: true },
    });
    if (!device) throw new NotFoundException('Appareil introuvable');
    return device;
  }
}
