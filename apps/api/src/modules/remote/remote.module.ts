import { Module } from '@nestjs/common';
import { CallsModule } from '../calls/calls.module';
import { RemoteSessionsController } from './remote-sessions.controller';
import { RemoteSessionsService } from './remote-sessions.service';

/** Bureau à distance : demande, consentement, sessions limitées, journalisation. */
@Module({
  imports: [CallsModule],
  controllers: [RemoteSessionsController],
  providers: [RemoteSessionsService],
})
export class RemoteModule {}
