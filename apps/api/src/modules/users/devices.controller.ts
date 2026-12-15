import { deviceUpdateSchema } from '@bureau/shared';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import type { z } from 'zod';
import { type RequestMeta, ReqMeta } from '../../common/request-meta';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentAuth } from '../auth/auth.guard';
import type { AuthContext } from '../auth/session-validator';
import { DevicesService } from './devices.service';

@Controller('devices')
export class DevicesController {
  constructor(@Inject(DevicesService) private readonly devices: DevicesService) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    return { devices: await this.devices.list(auth) };
  }

  @Patch(':deviceId')
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('deviceId', new ParseUUIDPipe()) deviceId: string,
    @Body(new ZodValidationPipe(deviceUpdateSchema)) body: z.output<typeof deviceUpdateSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { device: await this.devices.update(auth, deviceId, body, meta) };
  }

  @Delete(':deviceId')
  @HttpCode(204)
  async revoke(
    @CurrentAuth() auth: AuthContext,
    @Param('deviceId', new ParseUUIDPipe()) deviceId: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.devices.revoke(auth, deviceId, meta);
  }
}
