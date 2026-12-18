import { Controller, Get, Header, HttpCode } from '@nestjs/common';
import { Public } from '../auth/auth.guard';

/**
 * Anciens liens de téléchargement publics. Un fichier n'est plus jamais public : il n'est partagé
 * qu'avec des personnes de confiance ou les membres d'une conversation. Les anciennes URL répondent
 * « 410 Gone » avec une explication, sans rien révéler du fichier.
 */
@Controller('links')
export class LinksController {
  @Public()
  @Get(':token')
  @HttpCode(410)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  gone() {
    return {
      error: {
        code: 'GONE',
        message:
          'Les liens publics ne sont plus disponibles : demandez au propriétaire de partager le fichier avec vous dans Mosika-Desk.',
      },
    };
  }
}
