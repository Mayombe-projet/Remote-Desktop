import {
  type Message,
  type MessagePage,
  type Reaction,
  type sendMessageSchema,
  SocketEvent,
} from '@bureau/shared';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { z } from 'zod';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeServer } from '../realtime/realtime-server';
import { ChatAccess } from './chat-access';
import { messageInclude, type MessageRow, toMessage } from './chat-mapper';

type SendInput = z.output<typeof sendMessageSchema>;

@Injectable()
export class MessagesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChatAccess) private readonly access: ChatAccess,
    @Inject(RealtimeServer) private readonly realtime: RealtimeServer,
  ) {}

  /** Historique paginé par curseur (du plus récent au plus ancien), renvoyé en ordre chronologique. */
  async list(
    userId: string,
    conversationId: string,
    before: string | undefined,
    limit: number,
  ): Promise<MessagePage> {
    await this.access.requireMember(userId, conversationId);
    if (before) await this.requireMessageIn(conversationId, before);
    const rows = await this.prisma.message.findMany({
      where: { conversationId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      include: messageInclude,
    });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    return {
      messages: page.reverse().map((r) => toMessage(r, userId)),
      nextBefore: hasMore ? (page[0]?.id ?? null) : null,
    };
  }

  /**
   * Envoi idempotent : le message est persisté AVANT toute diffusion ; un renvoi avec le même
   * `clientMessageId` (après une coupure réseau) renvoie le message existant sans le dupliquer.
   */
  async send(
    userId: string,
    conversationId: string,
    input: SendInput,
  ): Promise<{ message: Message; created: boolean }> {
    await this.access.requireMember(userId, conversationId);
    const attachmentIds = [...new Set(input.attachmentFileIds)];
    if (!input.body && attachmentIds.length === 0) throw new BadRequestException('Message vide');

    const existing = await this.findByClientId(userId, input.clientMessageId);
    if (existing) return this.replay(existing, conversationId, userId);

    if (input.replyToId) await this.requireMessageIn(conversationId, input.replyToId);
    if (attachmentIds.length > 0) {
      // Seuls des fichiers prêts appartenant à l'expéditeur peuvent être joints : joindre un fichier
      // donne aux membres de la conversation le droit de le télécharger.
      const owned = await this.prisma.file.count({
        where: { id: { in: attachmentIds }, ownerId: userId, status: 'READY', deletedAt: null },
      });
      if (owned !== attachmentIds.length)
        throw new BadRequestException('Pièce jointe introuvable ou indisponible');
    }

    let row: MessageRow;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.message.create({
          data: {
            conversationId,
            senderId: userId,
            clientMessageId: input.clientMessageId,
            body: input.body,
            replyToId: input.replyToId ?? null,
            attachments: { create: attachmentIds.map((fileId, position) => ({ fileId, position })) },
          },
          include: messageInclude,
        });
        // L'expéditeur a lu et reçu son propre message ; la conversation remonte dans les listes.
        await tx.conversationMember.update({
          where: { conversationId_userId: { conversationId, userId } },
          data: {
            lastReadAt: created.createdAt,
            lastDeliveredAt: created.createdAt,
            lastReadMessageId: created.id,
          },
        });
        await tx.conversation.update({
          where: { id: conversationId },
          data: { updatedAt: created.createdAt },
        });
        return created;
      });
    } catch (err) {
      // Deux envois concurrents du même message : la contrainte d'unicité tranche.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const winner = await this.findByClientId(userId, input.clientMessageId);
        if (winner) return this.replay(winner, conversationId, userId);
      }
      throw err;
    }

    const message = toMessage(row, userId);
    this.realtime.toUsers(await this.access.activeMemberIds(conversationId), SocketEvent.MessageNew, {
      message,
    });
    return { message, created: true };
  }

  async edit(userId: string, messageId: string, body: string): Promise<Message> {
    const msg = await this.requireVisibleMessage(userId, messageId);
    if (msg.senderId !== userId) throw new ForbiddenException('Seul l’auteur peut modifier ce message');
    if (msg.deletedAt) throw new BadRequestException('Message supprimé');
    await this.prisma.message.update({ where: { id: messageId }, data: { body, editedAt: new Date() } });
    return this.broadcastUpdate(userId, msg.conversationId, messageId);
  }

  /** Suppression logique : par l'auteur, ou par un administrateur du groupe (modération). */
  async remove(userId: string, messageId: string): Promise<void> {
    const msg = await this.requireVisibleMessage(userId, messageId);
    if (msg.deletedAt) return;
    if (msg.senderId !== userId) {
      const m = await this.access.requireMember(userId, msg.conversationId);
      if (m.type !== 'GROUP' || m.role === 'MEMBER') {
        throw new ForbiddenException('Vous ne pouvez pas supprimer ce message');
      }
    }
    await this.prisma.$transaction([
      this.prisma.message.update({ where: { id: messageId }, data: { deletedAt: new Date(), body: '' } }),
      this.prisma.messageReaction.deleteMany({ where: { messageId } }),
    ]);
    this.realtime.toUsers(await this.access.activeMemberIds(msg.conversationId), SocketEvent.MessageDelete, {
      conversationId: msg.conversationId,
      messageId,
    });
  }

  async react(userId: string, messageId: string, emoji: Reaction, add: boolean): Promise<Message> {
    const msg = await this.requireVisibleMessage(userId, messageId);
    if (msg.deletedAt) throw new BadRequestException('Message supprimé');
    if (add) {
      await this.prisma.messageReaction.upsert({
        where: { messageId_userId_emoji: { messageId, userId, emoji } },
        create: { messageId, userId, emoji },
        update: {},
      });
    } else {
      await this.prisma.messageReaction.deleteMany({ where: { messageId, userId, emoji } });
    }
    return this.broadcastUpdate(userId, msg.conversationId, messageId);
  }

  /** Avance le pointeur de lecture (jamais en arrière) jusqu'au message indiqué. */
  async markRead(userId: string, conversationId: string, messageId: string): Promise<void> {
    await this.advancePointer(userId, conversationId, messageId, 'read');
  }

  /** Avance le pointeur de réception (appelé par les clients via Socket.IO). */
  async markDelivered(userId: string, conversationId: string, messageId: string): Promise<void> {
    await this.advancePointer(userId, conversationId, messageId, 'delivered');
  }

  // ───────────────────────────── Interne ─────────────────────────────

  private async advancePointer(
    userId: string,
    conversationId: string,
    messageId: string,
    kind: 'read' | 'delivered',
  ) {
    await this.access.requireMember(userId, conversationId);
    const msg = await this.requireMessageIn(conversationId, messageId);
    const at = msg.createdAt;
    // Mise à jour conditionnelle atomique : un pointeur ne recule jamais (accusés reçus dans le désordre).
    const updated =
      kind === 'read'
        ? await this.prisma.conversationMember.updateMany({
            where: { conversationId, userId, OR: [{ lastReadAt: null }, { lastReadAt: { lt: at } }] },
            data: { lastReadAt: at, lastReadMessageId: messageId },
          })
        : await this.prisma.conversationMember.updateMany({
            where: {
              conversationId,
              userId,
              OR: [{ lastDeliveredAt: null }, { lastDeliveredAt: { lt: at } }],
            },
            data: { lastDeliveredAt: at },
          });
    if (kind === 'read') {
      // Lire implique avoir reçu.
      await this.prisma.conversationMember.updateMany({
        where: { conversationId, userId, OR: [{ lastDeliveredAt: null }, { lastDeliveredAt: { lt: at } }] },
        data: { lastDeliveredAt: at },
      });
    }
    if (updated.count === 0) return;
    this.realtime.toUsers(
      await this.access.activeMemberIds(conversationId),
      kind === 'read' ? SocketEvent.MessageRead : SocketEvent.MessageDelivered,
      { conversationId, userId, at: at.toISOString() },
    );
  }

  private findByClientId(senderId: string, clientMessageId: string) {
    return this.prisma.message.findUnique({
      where: { senderId_clientMessageId: { senderId, clientMessageId } },
      include: messageInclude,
    });
  }

  private replay(row: MessageRow, conversationId: string, userId: string) {
    // Un identifiant client réutilisé pour une autre conversation est une erreur du client.
    if (row.conversationId !== conversationId) {
      throw new BadRequestException('clientMessageId déjà utilisé pour une autre conversation');
    }
    return { message: toMessage(row, userId), created: false };
  }

  private async requireMessageIn(conversationId: string, messageId: string) {
    const msg = await this.prisma.message.findFirst({
      where: { id: messageId, conversationId },
      select: { id: true, createdAt: true },
    });
    if (!msg) throw new NotFoundException('Message introuvable');
    return msg;
  }

  /** Message d'une conversation dont l'utilisateur est membre actif ; 404 sinon. */
  private async requireVisibleMessage(userId: string, messageId: string) {
    const msg = await this.prisma.message.findUnique({
      where: { id: messageId },
      select: { id: true, conversationId: true, senderId: true, deletedAt: true },
    });
    if (!msg) throw new NotFoundException('Message introuvable');
    await this.access.requireMember(userId, msg.conversationId).catch(() => {
      throw new NotFoundException('Message introuvable');
    });
    return msg;
  }

  /** Diffuse la nouvelle version d'un message ; `mine` des réactions est calculé pour chaque destinataire. */
  private async broadcastUpdate(userId: string, conversationId: string, messageId: string): Promise<Message> {
    const row = await this.prisma.message.findUniqueOrThrow({
      where: { id: messageId },
      include: messageInclude,
    });
    for (const memberId of await this.access.activeMemberIds(conversationId)) {
      this.realtime.toUsers([memberId], SocketEvent.MessageUpdate, { message: toMessage(row, memberId) });
    }
    return toMessage(row, userId);
  }
}
