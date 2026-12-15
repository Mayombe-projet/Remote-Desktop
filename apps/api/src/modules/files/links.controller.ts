import { Controller, Get, Header, Inject, Param, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../auth/auth.guard';
import { FilesService } from './files.service';

/**
 * Liens de téléchargement temporaires (publics, sans compte). Le jeton est opaque, stocké haché,
 * limité dans le temps et éventuellement en nombre de téléchargements. Réponse : redirection vers
 * une URL présignée de quelques minutes.
 */
@Controller('links')
export class LinksController {
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get(':token')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async open(@Param('token') token: string, @Res() res: Response): Promise<void> {
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Lien invalide' } });
      return;
    }
    res.redirect(302, await this.files.resolveLink(token));
  }
}
