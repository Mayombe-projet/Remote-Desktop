import {
  addMembersSchema,
  createConversationSchema,
  listMessagesSchema,
  markReadSchema,
  sendMessageSchema,
  setRoleSchema,
  updateConversationSchema,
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
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import { type RequestMeta, ReqMeta } from '../../common/request-meta';
import { ZodValidationPipe } from '../../common/zod-validation.pipe';
import { CurrentAuth } from '../auth/auth.guard';
import type { AuthContext } from '../auth/session-validator';
import { ConversationsService } from './conversations.service';
import { MessagesService } from './messages.service';

const id = (name: string) => Param(name, new ParseUUIDPipe());

@Controller('conversations')
export class ConversationsController {
  constructor(
    @Inject(ConversationsService) private readonly conversations: ConversationsService,
    @Inject(MessagesService) private readonly messages: MessagesService,
  ) {}

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    return { conversations: await this.conversations.list(auth.userId) };
  }

  /** 201 à la création ; 200 si la conversation privée existait déjà (création idempotente). */
  @Post()
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createConversationSchema)) body: z.output<typeof createConversationSchema>,
    @ReqMeta() meta: RequestMeta,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { conversation, created } = await this.conversations.create(auth.userId, body, meta);
    res.status(created ? 201 : 200);
    return { conversation };
  }

  @Get(':conversationId')
  async get(@CurrentAuth() auth: AuthContext, @id('conversationId') conversationId: string) {
    return { conversation: await this.conversations.get(auth.userId, conversationId) };
  }

  @Patch(':conversationId')
  async update(
    @CurrentAuth() auth: AuthContext,
    @id('conversationId') conversationId: string,
    @Body(new ZodValidationPipe(updateConversationSchema)) body: z.output<typeof updateConversationSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { conversation: await this.conversations.update(auth.userId, conversationId, body, meta) };
  }

  @Delete(':conversationId')
  @HttpCode(204)
  async remove(
    @CurrentAuth() auth: AuthContext,
    @id('conversationId') conversationId: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.conversations.remove(auth.userId, conversationId, meta);
  }

  @Post(':conversationId/members')
  async addMembers(
    @CurrentAuth() auth: AuthContext,
    @id('conversationId') conversationId: string,
    @Body(new ZodValidationPipe(addMembersSchema)) body: z.output<typeof addMembersSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return {
      conversation: await this.conversations.addMembers(auth.userId, conversationId, body.userIds, meta),
    };
  }

  /** Retrait d'un membre, ou départ volontaire quand `userId` est l'utilisateur courant. */
  @Delete(':conversationId/members/:userId')
  @HttpCode(204)
  async removeMember(
    @CurrentAuth() auth: AuthContext,
    @id('conversationId') conversationId: string,
    @id('userId') userId: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.conversations.removeMember(auth.userId, conversationId, userId, meta);
  }

  @Patch(':conversationId/members/:userId')
  async setRole(
    @CurrentAuth() auth: AuthContext,
    @id('conversationId') conversationId: string,
    @id('userId') userId: string,
    @Body(new ZodValidationPipe(setRoleSchema)) body: z.output<typeof setRoleSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return {
      conversation: await this.conversations.setRole(auth.userId, conversationId, userId, body.role, meta),
    };
  }

  @Get(':conversationId/messages')
  list_messages(
    @CurrentAuth() auth: AuthContext,
    @id('conversationId') conversationId: string,
    @Query(new ZodValidationPipe(listMessagesSchema)) query: z.output<typeof listMessagesSchema>,
  ) {
    return this.messages.list(auth.userId, conversationId, query.before, query.limit);
  }

  /** 201 à la création ; 200 si le message avait déjà été reçu (renvoi idempotent). */
  @Post(':conversationId/messages')
  async send(
    @CurrentAuth() auth: AuthContext,
    @id('conversationId') conversationId: string,
    @Body(new ZodValidationPipe(sendMessageSchema)) body: z.output<typeof sendMessageSchema>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { message, created } = await this.messages.send(auth.userId, conversationId, body);
    res.status(created ? 201 : 200);
    return { message };
  }

  @Post(':conversationId/read')
  @HttpCode(204)
  async markRead(
    @CurrentAuth() auth: AuthContext,
    @id('conversationId') conversationId: string,
    @Body(new ZodValidationPipe(markReadSchema)) body: z.output<typeof markReadSchema>,
  ): Promise<void> {
    await this.messages.markRead(auth.userId, conversationId, body.messageId);
  }
}
