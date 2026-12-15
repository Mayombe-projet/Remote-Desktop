import { Module } from '@nestjs/common';
import { ChatModule } from '../chat/chat.module';
import { CallsController } from './calls.controller';
import { CallsGateway } from './calls.gateway';
import { CallsService } from './calls.service';
import { IceService } from './ice.service';

/** Appels audio et vidéo : signalisation, participants, identifiants de pair et TURN éphémères. */
@Module({
  imports: [ChatModule],
  controllers: [CallsController],
  providers: [CallsService, CallsGateway, IceService],
  exports: [IceService],
})
export class CallsModule {}
