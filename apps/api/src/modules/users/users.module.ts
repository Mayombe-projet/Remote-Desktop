import { Module } from '@nestjs/common';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

/** Utilisateurs et appareils : profils, recherche, gestion des appareils. */
@Module({
  controllers: [UsersController, DevicesController],
  providers: [UsersService, DevicesService],
})
export class UsersModule {}
