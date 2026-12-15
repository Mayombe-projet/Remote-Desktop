import { Global, Module } from '@nestjs/common';
import { ENV, type Env } from '../../config/env';
import { ChatModule } from '../chat/chat.module';
import { FileAccess } from './file-access';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { LinksController } from './links.controller';
import { OBJECT_STORAGE, S3ObjectStorage } from './object-storage';

/** Fichiers : dépôt présigné, contrôle du contenu, droits, partage, liens temporaires. */
@Global()
@Module({
  imports: [ChatModule],
  controllers: [FilesController, LinksController],
  providers: [
    { provide: OBJECT_STORAGE, inject: [ENV], useFactory: (env: Env) => new S3ObjectStorage(env) },
    FileAccess,
    FilesService,
  ],
  exports: [OBJECT_STORAGE],
})
export class FilesModule {}
