import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { ENV, type Env } from '../../config/env';
import { PrismaClient } from '../../generated/prisma/client';

/**
 * Client Prisma (driver adapter `pg`). La connexion est paresseuse : l'API démarre même si la
 * base est momentanément indisponible, et la sonde /health/ready le signale.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(@Inject(ENV) env: Env) {
    super({ adapter: new PrismaPg({ connectionString: env.DATABASE_URL }) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
