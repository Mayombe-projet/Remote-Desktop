import { editMessageSchema, reactionSchema } from '@bureau/shared';
import { Body, Controller, Delete, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Put } from '@nestjs/common';
import type { z } from 'zod';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentAuth } from '../auth/auth.guard';
import type { AuthContext } from '../auth/session-validator';
import { MessagesService } from './messages.service';

const emojiPipe = new ZodValidationPipe(reactionSchema);

@Controller('messages')
export class MessagesController {
  constructor(@Inject(MessagesService) private readonly messages: MessagesService) {}

  @Patch(':messageId')
  async edit(
    @CurrentAuth() auth: AuthContext,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
    @Body(new ZodValidationPipe(editMessageSchema)) body: z.output<typeof editMessageSchema>,
  ) {
    return { message: await this.messages.edit(auth.userId, messageId, body.body) };
  }

  @Delete(':messageId')
  @HttpCode(204)
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
  ): Promise<void> {
    await this.messages.remove(auth.userId, messageId);
  }

  /** Ajout idempotent d'une réaction (PUT) ; l'emoji est passé encodé dans l'URL. */
  @Put(':messageId/reactions/:emoji')
  async react(
    @CurrentAuth() auth: AuthContext,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
    @Param('emoji', emojiPipe) emoji: z.output<typeof reactionSchema>,
  ) {
    return { message: await this.messages.react(auth.userId, messageId, emoji, true) };
  }

  @Delete(':messageId/reactions/:emoji')
  async unreact(
    @CurrentAuth() auth: AuthContext,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
    @Param('emoji', emojiPipe) emoji: z.output<typeof reactionSchema>,
  ) {
    return { message: await this.messages.react(auth.userId, messageId, emoji, false) };
  }
}
