import { Controller, Get, HttpCode, Inject, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../auth/auth.guard';
import { OBJECT_STORAGE, type ObjectStorage } from '../files/object-storage';
import { PrismaService } from '../prisma/prisma.service';

/** Sondes utilisées par les healthchecks Docker et Traefik. Routes publiques. */
@Public()
@Controller('health')
export class HealthController {
  constructor(
    @Inject(PrismaService) private readonly prisma: Pick<PrismaService, '$queryRaw'>,
    @Inject(OBJECT_STORAGE) private readonly storage: Pick<ObjectStorage, 'isReachable'>,
  ) {}

  /** Liveness : le processus répond. */
  @Get()
  @HttpCode(200)
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /** Readiness : les dépendances critiques (PostgreSQL, stockage S3) sont joignables. */
  @Get('ready')
  async ready(): Promise<{ status: 'ok'; checks: { database: 'up'; storage: 'up' } }> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException('Base de données indisponible');
    }
    if (!(await this.storage.isReachable())) throw new ServiceUnavailableException('Stockage indisponible');
    return { status: 'ok', checks: { database: 'up', storage: 'up' } };
  }
}
