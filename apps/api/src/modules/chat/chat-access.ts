import type { MemberRole } from '@bureau/shared';
import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface Membership {
  conversationId: string;
  type: 'DIRECT' | 'GROUP';
  role: MemberRole;
}

/** Niveau de rôle requis pour une action, du moins au plus privilégié. */
const RANK: Record<MemberRole, number> = { MEMBER: 0, ADMIN: 1, OWNER: 2 };

/**
 * Contrôle d'accès unique du chat : toute opération (HTTP ou Socket.IO) passe par ici.
 * Une conversation inexistante, supprimée ou dont l'utilisateur n'est pas membre actif renvoie
 * la même erreur 404 : on ne révèle pas l'existence des conversations d'autrui.
 */
@Injectable()
export class ChatAccess {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async requireMember(
    userId: string,
    conversationId: string,
    minRole: MemberRole = 'MEMBER',
  ): Promise<Membership> {
    const m = await this.prisma.conversationMember.findFirst({
      where: { conversationId, userId, leftAt: null, conversation: { deletedAt: null } },
      select: { role: true, conversation: { select: { type: true } } },
    });
    if (!m) throw new NotFoundException('Conversation introuvable');
    if (RANK[m.role] < RANK[minRole])
      throw new ForbiddenException('Droits insuffisants dans cette conversation');
    return { conversationId, type: m.conversation.type, role: m.role };
  }

  async requireGroup(
    userId: string,
    conversationId: string,
    minRole: MemberRole = 'MEMBER',
  ): Promise<Membership> {
    const m = await this.requireMember(userId, conversationId, minRole);
    if (m.type !== 'GROUP') throw new ForbiddenException('Action réservée aux groupes');
    return m;
  }

  /** Identifiants des membres actifs (destinataires des diffusions temps réel). */
  async activeMemberIds(conversationId: string): Promise<string[]> {
    const rows = await this.prisma.conversationMember.findMany({
      where: { conversationId, leftAt: null },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  static outranks(actor: MemberRole, target: MemberRole): boolean {
    return RANK[actor] > RANK[target];
  }
}
