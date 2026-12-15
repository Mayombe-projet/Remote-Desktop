import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../prisma/prisma.service';

const DAY = 86_400_000;

/** Durées de conservation (docs/DATABASE.md, « Rétention »). */
export const RETENTION = {
  /** Jetons de rafraîchissement expirés ou consommés. */
  refreshTokensDays: 7,
  /** Jetons de vérification d'e-mail et de réinitialisation, après expiration ou usage. */
  verificationTokensDays: 7,
  /** Sessions révoquées ou expirées (leurs jetons sont supprimés avec elles). */
  sessionsDays: 90,
  auditLogsDays: 365,
  remoteSessionEventsDays: 365,
  callEventsDays: 180,
  /** Métadonnées des fichiers supprimés (l'objet S3 est effacé dès la suppression). */
  deletedFilesDays: 30,
} as const;

export type RetentionReport = Record<keyof typeof RETENTION, number>;

/** Clé du verrou consultatif PostgreSQL : une seule instance de l'API purge à la fois. */
const LOCK_KEY = 0x6275_7265; // « bure »
/** Première purge peu après le démarrage, pour ne pas alourdir la mise en route. */
const FIRST_RUN_DELAY_MS = 60_000;

/**
 * Purges périodiques de rétention. Les journaux et jetons ne sont pas conservés au-delà du nécessaire
 * (vie privée, volume). Chaque passage s'exécute dans une transaction protégée par un verrou
 * consultatif : plusieurs instances de l'API ne purgent jamais en même temps.
 */
@Injectable()
export class RetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RetentionService.name);
  private timers: NodeJS.Timeout[] = [];

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    if (!this.env.RETENTION_ENABLED) return;
    const tick = () =>
      void this.run().catch((err: unknown) =>
        this.logger.error('Purge de rétention en échec', err instanceof Error ? err.stack : err),
      );
    const first = setTimeout(tick, FIRST_RUN_DELAY_MS);
    const every = setInterval(tick, this.env.RETENTION_INTERVAL_HOURS * 3_600_000);
    first.unref();
    every.unref();
    this.timers = [first, every];
  }

  onModuleDestroy(): void {
    for (const t of this.timers) clearTimeout(t);
  }

  /** Exécute un passage. Renvoie `null` si une autre instance purge déjà. */
  async run(now: Date = new Date()): Promise<RetentionReport | null> {
    const before = (days: number) => new Date(now.getTime() - days * DAY);
    const report = await this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<{ locked: boolean }[]>`
          SELECT pg_try_advisory_xact_lock(${LOCK_KEY}) AS locked`;
        if (rows[0]?.locked !== true) return null;

        const refresh = before(RETENTION.refreshTokensDays);
        const verification = before(RETENTION.verificationTokensDays);
        const sessions = before(RETENTION.sessionsDays);
        return {
          refreshTokensDays: (
            await tx.refreshToken.deleteMany({
              where: { OR: [{ expiresAt: { lt: refresh } }, { usedAt: { lt: refresh } }] },
            })
          ).count,
          verificationTokensDays: (
            await tx.verificationToken.deleteMany({
              where: { OR: [{ expiresAt: { lt: verification } }, { usedAt: { lt: verification } }] },
            })
          ).count,
          sessionsDays: (
            await tx.userSession.deleteMany({
              where: { OR: [{ revokedAt: { lt: sessions } }, { expiresAt: { lt: sessions } }] },
            })
          ).count,
          auditLogsDays: (
            await tx.auditLog.deleteMany({ where: { createdAt: { lt: before(RETENTION.auditLogsDays) } } })
          ).count,
          remoteSessionEventsDays: (
            await tx.remoteSessionEvent.deleteMany({
              where: { createdAt: { lt: before(RETENTION.remoteSessionEventsDays) } },
            })
          ).count,
          callEventsDays: (
            await tx.callEvent.deleteMany({ where: { createdAt: { lt: before(RETENTION.callEventsDays) } } })
          ).count,
          // Une pièce jointe garde ses métadonnées tant que le message qui la cite existe.
          deletedFilesDays: (
            await tx.file.deleteMany({
              where: {
                status: 'DELETED',
                deletedAt: { lt: before(RETENTION.deletedFilesDays) },
                attachments: { none: {} },
              },
            })
          ).count,
        } satisfies RetentionReport;
      },
      { timeout: 300_000 },
    );
    if (report === null) {
      this.logger.log('Purge de rétention déjà en cours sur une autre instance');
      return null;
    }
    const total = Object.values(report).reduce((a, b) => a + b, 0);
    if (total > 0) this.logger.log(`Purge de rétention : ${JSON.stringify(report)}`);
    return report;
  }
}
