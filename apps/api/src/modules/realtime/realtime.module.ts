import { Global, Module } from '@nestjs/common';
import { DeviceEvents } from './device-events';
import { PresenceService } from './presence.service';
import { RealtimeGateway } from './realtime.gateway';
import { RealtimeServer } from './realtime-server';

@Global()
@Module({
  providers: [RealtimeGateway, RealtimeServer, PresenceService, DeviceEvents],
  exports: [RealtimeServer, PresenceService, DeviceEvents],
})
export class RealtimeModule {}
