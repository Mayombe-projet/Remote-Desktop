import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** Actions journalisées. Liste fermée pour garder des requêtes d'audit fiables. */
export type AuditAction =
  | 'auth.register'
  | 'auth.login'
  | 'auth.login_failed'
  | 'auth.login_locked'
  | 'auth.refresh_reuse_detected'
  | 'auth.logout'
  | 'auth.logout_all'
  | 'auth.session_revoked'
  | 'auth.password_reset_requested'
  | 'auth.password_reset'
  | 'auth.password_changed'
  | 'file.trust_added'
  | 'file.trust_removed'
  | 'auth.email_verified'
  | 'auth.mfa_challenge'
  | 'auth.mfa_failed'
  | 'auth.mfa_recovery_used'
  | 'auth.mfa_totp_enabled'
  | 'auth.mfa_totp_disabled'
  | 'auth.mfa_email_enabled'
  | 'auth.mfa_email_disabled'
  | 'auth.mfa_recovery_regenerated'
  | 'user.profile_updated'
  | 'user.avatar_updated'
  | 'user.avatar_removed'
  | 'device.updated'
  | 'device.remote_control_enabled'
  | 'device.remote_control_disabled'
  | 'device.revoked'
  | 'conversation.created'
  | 'conversation.updated'
  | 'conversation.deleted'
  | 'conversation.members_added'
  | 'conversation.member_removed'
  | 'conversation.left'
  | 'conversation.role_changed'
  | 'file.deleted'
  | 'file.quarantined'
  | 'file.shared'
  | 'file.unshared'
  | 'file.link_created'
  | 'remote.requested'
  | 'remote.trust_added'
  | 'remote.trust_removed'
  | 'remote.accepted'
  | 'remote.rejected'
  | 'remote.terminated';

export interface AuditEntry {
  action: AuditAction;
  actorUserId?: string | null;
  actorDeviceId?: string | null;
  targetType?: string;
  targetId?: string;
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Prisma.InputJsonValue;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Écrit une entrée d'audit. Ne doit jamais faire échouer l'opération métier :
   * une erreur d'écriture est journalisée puis ignorée.
   */
  async log(entry: AuditEntry, tx: Pick<PrismaService, 'auditLog'> = this.prisma): Promise<void> {
    try {
      await tx.auditLog.create({
        data: {
          action: entry.action,
          actorUserId: entry.actorUserId ?? null,
          actorDeviceId: entry.actorDeviceId ?? null,
          targetType: entry.targetType ?? null,
          targetId: entry.targetId ?? null,
          ip: entry.ip ?? null,
          userAgent: entry.userAgent ?? null,
          ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
        },
      });
    } catch (err) {
      this.logger.error(`Échec d'écriture d'audit (${entry.action})`, err instanceof Error ? err.stack : err);
    }
  }

  countRecent(action: AuditAction, actorUserId: string, since: Date): Promise<number> {
    return this.prisma.auditLog.count({ where: { action, actorUserId, createdAt: { gte: since } } });
  }
}
