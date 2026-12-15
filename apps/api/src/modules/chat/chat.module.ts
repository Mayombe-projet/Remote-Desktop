import { Module } from '@nestjs/common';
import { ChatAccess } from './chat-access';
import { ChatGateway } from './chat.gateway';
import { ConversationsController } from './conversations.controller';
import { ConversationsService } from './conversations.service';
import { MessagesController } from './messages.controller';
import { MessagesService } from './messages.service';

/** Chat : conversations privées et de groupe, messages, réactions, accusés, saisie en cours. */
@Module({
  controllers: [ConversationsController, MessagesController],
  providers: [ChatAccess, ConversationsService, MessagesService, ChatGateway],
  exports: [ChatAccess],
})
export class ChatModule {}
