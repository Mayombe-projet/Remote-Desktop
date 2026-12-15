import {
  completeUploadSchema,
  createLinkSchema,
  listFilesSchema,
  renameFileSchema,
  shareFileSchema,
  startUploadSchema,
} from '@bureau/shared';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { type RequestMeta, ReqMeta } from '../../common/request-meta';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentAuth } from '../auth/auth.guard';
import type { AuthContext } from '../auth/session-validator';
import { FilesService } from './files.service';

const id = (name: string) => Param(name, new ParseUUIDPipe());
const downloadQuery = z.object({
  inline: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});

@Controller('files')
export class FilesController {
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  @Get()
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(listFilesSchema)) q: z.output<typeof listFilesSchema>,
  ) {
    return { files: await this.files.list(auth.userId, q.scope) };
  }

  /** Prépare un dépôt et renvoie les URLs présignées (contenu déposé directement sur le stockage). */
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('uploads')
  startUpload(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(startUploadSchema)) body: z.output<typeof startUploadSchema>,
  ) {
    return this.files.startUpload(auth.userId, body);
  }

  @Post(':fileId/complete')
  @HttpCode(200)
  async complete(
    @CurrentAuth() auth: AuthContext,
    @id('fileId') fileId: string,
    @Body(new ZodValidationPipe(completeUploadSchema)) body: z.output<typeof completeUploadSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { file: await this.files.completeUpload(auth.userId, fileId, body, meta) };
  }

  @Get(':fileId')
  async get(@CurrentAuth() auth: AuthContext, @id('fileId') fileId: string) {
    return { file: await this.files.get(auth.userId, fileId) };
  }

  @Get(':fileId/download')
  download(
    @CurrentAuth() auth: AuthContext,
    @id('fileId') fileId: string,
    @Query(new ZodValidationPipe(downloadQuery)) q: z.output<typeof downloadQuery>,
  ) {
    return this.files.downloadUrl(auth.userId, fileId, q.inline);
  }

  @Patch(':fileId')
  async rename(
    @CurrentAuth() auth: AuthContext,
    @id('fileId') fileId: string,
    @Body(new ZodValidationPipe(renameFileSchema)) body: z.output<typeof renameFileSchema>,
  ) {
    return { file: await this.files.rename(auth.userId, fileId, body.displayName) };
  }

  @Delete(':fileId')
  @HttpCode(204)
  async remove(
    @CurrentAuth() auth: AuthContext,
    @id('fileId') fileId: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.files.remove(auth.userId, fileId, meta);
  }

  @Get(':fileId/permissions')
  async permissions(@CurrentAuth() auth: AuthContext, @id('fileId') fileId: string) {
    return { permissions: await this.files.listPermissions(auth.userId, fileId) };
  }

  @Post(':fileId/share')
  async share(
    @CurrentAuth() auth: AuthContext,
    @id('fileId') fileId: string,
    @Body(new ZodValidationPipe(shareFileSchema)) body: z.output<typeof shareFileSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { permission: await this.files.share(auth.userId, fileId, body, meta) };
  }

  @Delete(':fileId/permissions/:permissionId')
  @HttpCode(204)
  async unshare(
    @CurrentAuth() auth: AuthContext,
    @id('fileId') fileId: string,
    @id('permissionId') permissionId: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.files.unshare(auth.userId, fileId, permissionId, meta);
  }

  @Get(':fileId/links')
  async links(@CurrentAuth() auth: AuthContext, @id('fileId') fileId: string) {
    return { links: await this.files.listLinks(auth.userId, fileId) };
  }

  @Post(':fileId/links')
  createLink(
    @CurrentAuth() auth: AuthContext,
    @id('fileId') fileId: string,
    @Body(new ZodValidationPipe(createLinkSchema)) body: z.output<typeof createLinkSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.files.createLink(auth.userId, fileId, body, meta);
  }

  @Delete(':fileId/links/:linkId')
  @HttpCode(204)
  async revokeLink(
    @CurrentAuth() auth: AuthContext,
    @id('fileId') fileId: string,
    @id('linkId') linkId: string,
  ): Promise<void> {
    await this.files.revokeLink(auth.userId, fileId, linkId);
  }
}
