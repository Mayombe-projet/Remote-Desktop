import {
  type ConversationDetail,
  type ConversationSummary,
  type createConversationSchema,
  GROUP_MAX_MEMBERS,
  type Member,
  type MemberRole,
  SocketEvent,
  type updateConversationSchema,
} from '@bureau/shared';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { z } from 'zod';
import type { RequestMeta } from '../../common/request-meta';
import { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { PresenceService } from '../realtime/presence.service';
import { RealtimeServer } from '../realtime/realtime-server';
import { ChatAccess } from './chat-access';
import { messageInclude, toMessage, toUserRef, userRefSelect } from './chat-mapper';

type CreateInput = z.output<typeof createConversationSchema>;
type UpdateInput = z.output<typeof updateConversationSchema>;

const LIST_LIMIT = 100;

/** Clé unique d'une conversation privée : indépendante de l'ordre des participants. */
export function directKeyFor(a: string, b: string): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

@Injectable()
export class ConversationsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChatAccess) private readonly access: ChatAccess,
    @Inject(PresenceService) private readonly presence: PresenceService,
    @Inject(RealtimeServer) private readonly realtime: RealtimeServer,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  // ───────────────────────────── Lecture ─────────────────────────────

  async list(userId: string): Promise<ConversationSummary[]> {
    const memberships = await this.prisma.conversationMember.findMany({
      where: { userId, leftAt: null, conversation: { deletedAt: null } },
      orderBy: { conversation: { updatedAt: 'desc' } },
      take: LIST_LIMIT,
      select: { conversationId: true },
    });
    return Promise.all(memberships.map((m) => this.summary(userId, m.conversationId)));
  }

  async get(userId: string, conversationId: string): Promise<ConversationDetail> {
    await this.access.requireMember(userId, conversationId);
    const [summary, members] = await Promise.all([
      this.summary(userId, conversationId),
      this.prisma.conversationMember.findMany({
        where: { conversationId, leftAt: null },
        // Propriétaire, puis administrateurs, puis membres (ordre de l'énumération), puis ancienneté.
        orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
        select: {
          role: true,
          joinedAt: true,
          lastReadAt: true,
          lastDeliveredAt: true,
          user: { select: userRefSelect },
        },
      }),
    ]);
    return {
      ...summary,
      members: members.map((m): Member => ({
        user: toUserRef(m.user),
        role: m.role,
        joinedAt: m.joinedAt.toISOString(),
        lastReadAt: m.lastReadAt?.toISOString() ?? null,
        lastDeliveredAt: m.lastDeliveredAt?.toISOString() ?? null,
      })),
    };
  }

  // ───────────────────────────── Création ─────────────────────────────

  /** Conversation privée : idempotente (la même paire d'utilisateurs obtient toujours la même conversation). */
  async create(
    userId: string,
    input: CreateInput,
    meta: RequestMeta,
  ): Promise<{ conversation: ConversationDetail; created: boolean }> {
    if (input.type === 'DIRECT') {
      if (input.userId === userId)
        throw new BadRequestException('Impossible d’ouvrir une conversation avec vous-même');
      await this.requireActiveUsers([input.userId]);
      const directKey = directKeyFor(userId, input.userId);
      const existing = await this.prisma.conversation.findUnique({
        where: { directKey },
        select: { id: true },
      });
      if (existing) return { conversation: await this.get(userId, existing.id), created: false };
      try {
        const conv = await this.prisma.conversation.create({
          data: {
            type: 'DIRECT',
            directKey,
            createdById: userId,
            members: {
              create: [
                { userId, role: 'MEMBER' },
                { userId: input.userId, role: 'MEMBER' },
              ],
            },
          },
          select: { id: true },
        });
        this.realtime.toUsers([userId, input.userId], SocketEvent.ConversationJoin, {
          conversationId: conv.id,
        });
        return { conversation: await this.get(userId, conv.id), created: true };
      } catch (err) {
        // Création concurrente de la même paire : on renvoie celle qui a gagné.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          const winner = await this.prisma.conversation.findUniqueOrThrow({
            where: { directKey },
            select: { id: true },
          });
          return { conversation: await this.get(userId, winner.id), created: false };
        }
        throw err;
      }
    }

    const memberIds = [...new Set(input.memberIds)].filter((id) => id !== userId);
    await this.requireActiveUsers(memberIds);
    const conv = await this.prisma.conversation.create({
      data: {
        type: 'GROUP',
        title: input.title,
        description: input.description ?? null,
        createdById: userId,
        members: {
          create: [
            { userId, role: 'OWNER' },
            ...memberIds.map((id) => ({ userId: id, role: 'MEMBER' as const })),
          ],
        },
      },
      select: { id: true },
    });
    await this.audit.log({
      action: 'conversation.created',
      actorUserId: userId,
      targetType: 'conversation',
      targetId: conv.id,
      metadata: { members: memberIds.length + 1 },
      ...meta,
    });
    this.realtime.toUsers([userId, ...memberIds], SocketEvent.ConversationJoin, { conversationId: conv.id });
    return { conversation: await this.get(userId, conv.id), created: true };
  }

  // ───────────────────────────── Groupes ─────────────────────────────

  async update(
    userId: string,
    conversationId: string,
    input: UpdateInput,
    meta: RequestMeta,
  ): Promise<ConversationDetail> {
    await this.access.requireGroup(userId, conversationId, 'ADMIN');
    await this.prisma.conversation.update({
      where: { id: conversationId },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
      },
    });
    await this.audit.log({
      action: 'conversation.updated',
      actorUserId: userId,
      targetType: 'conversation',
      targetId: conversationId,
      ...meta,
    });
    await this.notifyUpdated(conversationId);
    return this.get(userId, conversationId);
  }

  async remove(userId: string, conversationId: string, meta: RequestMeta): Promise<void> {
    await this.access.requireGroup(userId, conversationId, 'OWNER');
    const members = await this.access.activeMemberIds(conversationId);
    await this.prisma.conversation.update({ where: { id: conversationId }, data: { deletedAt: new Date() } });
    await this.audit.log({
      action: 'conversation.deleted',
      actorUserId: userId,
      targetType: 'conversation',
      targetId: conversationId,
      ...meta,
    });
    this.realtime.toUsers(members, SocketEvent.ConversationLeave, { conversationId });
  }

  async addMembers(
    userId: string,
    conversationId: string,
    userIds: string[],
    meta: RequestMeta,
  ): Promise<ConversationDetail> {
    await this.access.requireGroup(userId, conversationId, 'ADMIN');
    const ids = [...new Set(userIds)];
    await this.requireActiveUsers(ids);
    const current = await this.access.activeMemberIds(conversationId);
    const added = ids.filter((id) => !current.includes(id));
    if (current.length + added.length > GROUP_MAX_MEMBERS) {
      throw new BadRequestException(`Un groupe compte au plus ${GROUP_MAX_MEMBERS} membres`);
    }
    for (const id of added) {
      // Un ancien membre revient comme simple membre, avec un historique de lecture remis à zéro.
      await this.prisma.conversationMember.upsert({
        where: { conversationId_userId: { conversationId, userId: id } },
        create: { conversationId, userId: id, role: 'MEMBER' },
        update: {
          leftAt: null,
          role: 'MEMBER',
          joinedAt: new Date(),
          lastReadAt: null,
          lastDeliveredAt: null,
          lastReadMessageId: null,
        },
      });
    }
    if (added.length > 0) {
      await this.audit.log({
        action: 'conversation.members_added',
        actorUserId: userId,
        targetType: 'conversation',
        targetId: conversationId,
        metadata: { userIds: added },
        ...meta,
      });
      this.realtime.toUsers(added, SocketEvent.ConversationJoin, { conversationId });
      await this.notifyUpdated(conversationId);
    }
    return this.get(userId, conversationId);
  }

  /**
   * Retrait d'un membre, ou départ volontaire (`targetId === userId`).
   * - Un membre ne peut retirer que des membres de rang inférieur ; personne ne retire le propriétaire.
   * - Si le propriétaire part, la propriété passe au plus ancien administrateur, sinon au plus ancien membre.
   * - Le départ du dernier membre supprime le groupe.
   */
  async removeMember(
    userId: string,
    conversationId: string,
    targetId: string,
    meta: RequestMeta,
  ): Promise<void> {
    const self = targetId === userId;
    const actor = await this.access.requireGroup(userId, conversationId, self ? 'MEMBER' : 'ADMIN');
    const target = self
      ? actor
      : await this.access.requireMember(targetId, conversationId).catch(() => {
          throw new NotFoundException('Membre introuvable');
        });
    if (!self && !ChatAccess.outranks(actor.role, target.role)) {
      throw new ForbiddenException('Vous ne pouvez pas retirer ce membre');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.conversationMember.update({
        where: { conversationId_userId: { conversationId, userId: targetId } },
        data: { leftAt: new Date(), role: 'MEMBER' },
      });
      if (target.role === 'OWNER') {
        const successor = await tx.conversationMember.findFirst({
          where: { conversationId, leftAt: null },
          orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }], // enum : OWNER < ADMIN < MEMBER
          select: { userId: true },
        });
        if (successor) {
          await tx.conversationMember.update({
            where: { conversationId_userId: { conversationId, userId: successor.userId } },
            data: { role: 'OWNER' },
          });
        } else {
          await tx.conversation.update({ where: { id: conversationId }, data: { deletedAt: new Date() } });
        }
      }
    });

    await this.audit.log({
      action: self ? 'conversation.left' : 'conversation.member_removed',
      actorUserId: userId,
      targetType: 'conversation',
      targetId: conversationId,
      metadata: { userId: targetId },
      ...meta,
    });
    this.realtime.toUsers([targetId], SocketEvent.ConversationLeave, { conversationId });
    await this.notifyUpdated(conversationId);
  }

  /** Seul le propriétaire nomme ou retire des administrateurs. */
  async setRole(
    userId: string,
    conversationId: string,
    targetId: string,
    role: Exclude<MemberRole, 'OWNER'>,
    meta: RequestMeta,
  ): Promise<ConversationDetail> {
    await this.access.requireGroup(userId, conversationId, 'OWNER');
    if (targetId === userId)
      throw new ConflictException('Le propriétaire ne peut pas changer son propre rôle');
    await this.access.requireMember(targetId, conversationId).catch(() => {
      throw new NotFoundException('Membre introuvable');
    });
    await this.prisma.conversationMember.update({
      where: { conversationId_userId: { conversationId, userId: targetId } },
      data: { role },
    });
    await this.audit.log({
      action: 'conversation.role_changed',
      actorUserId: userId,
      targetType: 'conversation',
      targetId: conversationId,
      metadata: { userId: targetId, role },
      ...meta,
    });
    await this.notifyUpdated(conversationId);
    return this.get(userId, conversationId);
  }

  // ───────────────────────────── Interne ─────────────────────────────

  private async summary(userId: string, conversationId: string): Promise<ConversationSummary> {
    const conv = await this.prisma.conversation.findUniqueOrThrow({
      where: { id: conversationId },
      select: {
        id: true,
        type: true,
        title: true,
        description: true,
        updatedAt: true,
        members: {
          where: { leftAt: null },
          select: {
            userId: true,
            role: true,
            joinedAt: true,
            lastReadAt: true,
            user: { select: userRefSelect },
          },
        },
      },
    });
    const me = conv.members.find((m) => m.userId === userId);
    if (!me) throw new NotFoundException('Conversation introuvable');
    const peerRow = conv.type === 'DIRECT' ? conv.members.find((m) => m.userId !== userId) : undefined;
    const peer = peerRow
      ? { ...toUserRef(peerRow.user), presence: await this.presence.viewFor(userId, peerRow.userId) }
      : null;

    const [last, unreadCount] = await Promise.all([
      this.prisma.message.findFirst({
        where: { conversationId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: messageInclude,
      }),
      this.prisma.message.count({
        where: {
          conversationId,
          deletedAt: null,
          senderId: { not: userId },
          createdAt: { gt: me.lastReadAt ?? me.joinedAt },
        },
      }),
    ]);

    return {
      id: conv.id,
      type: conv.type,
      title: conv.type === 'GROUP' ? (conv.title ?? 'Groupe') : (peer?.fullName ?? 'Conversation'),
      description: conv.description,
      myRole: me.role,
      peer,
      memberCount: conv.members.length,
      lastMessage: last ? toMessage(last, userId) : null,
      unreadCount,
      updatedAt: conv.updatedAt.toISOString(),
    };
  }

  private async requireActiveUsers(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const found = await this.prisma.user.count({
      where: { id: { in: ids }, status: 'ACTIVE', deletedAt: null },
    });
    if (found !== ids.length) throw new BadRequestException('Utilisateur introuvable');
  }

  private async notifyUpdated(conversationId: string): Promise<void> {
    this.realtime.toUsers(
      await this.access.activeMemberIds(conversationId),
      SocketEvent.ConversationUpdated,
      {
        conversationId,
      },
    );
  }
}
