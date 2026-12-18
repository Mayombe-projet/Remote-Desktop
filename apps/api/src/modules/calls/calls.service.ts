import { type Call, type CallSession, type CallType, type MediaState, SocketEvent } from '@bureau/shared';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { AuthContext } from '../auth/session-validator';
import { ChatAccess } from '../chat/chat-access';
import { userRefSelect, toUserRef } from '../chat/chat-mapper';
import { ENV, type Env } from '../../config/env';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PresenceService } from '../realtime/presence.service';
import { RealtimeServer } from '../realtime/realtime-server';
import { IceService } from './ice.service';

const callInclude = {
  initiator: { select: userRefSelect },
  conversation: {
    select: {
      type: true,
      title: true,
      members: { where: { leftAt: null }, select: { userId: true, user: { select: userRefSelect } } },
    },
  },
  participants: {
    orderBy: { joinedAt: { sort: 'asc', nulls: 'last' } },
    select: {
      userId: true,
      deviceId: true,
      status: true,
      peerId: true,
      joinedAt: true,
      leftAt: true,
      user: { select: userRefSelect },
    },
  },
} satisfies Prisma.CallInclude;

type CallRow = Prisma.CallGetPayload<{ include: typeof callInclude }>;
type EndReason = 'ended' | 'missed' | 'rejected' | 'empty';

const ONGOING = ['RINGING', 'ACTIVE'] as const;

/**
 * Appels audio et vidéo (topologie mesh). L'API décide qui participe ; les médias transitent en
 * pair-à-pair (DTLS-SRTP) ou via le relais TURN.
 *
 * Règles :
 *  - un seul appel en cours par conversation ; seuls ses membres actifs peuvent appeler ou rejoindre ;
 *  - un participant est attaché à UN appareil ; les identifiants PeerJS ne sont révélés qu'aux
 *    participants ayant rejoint, et un client n'accepte que les pairs annoncés par le serveur ;
 *  - sans réponse au bout de CALL_RING_TIMEOUT_SECONDS : appel manqué ;
 *  - un appareil déconnecté du temps réel quitte l'appel après CALL_DISCONNECT_GRACE_SECONDS.
 */
@Injectable()
export class CallsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Calls');
  private readonly ringTimers = new Map<string, NodeJS.Timeout>();
  private readonly graceTimers = new Map<string, NodeJS.Timeout>();
  /** Enregistrements en cours (« appel:utilisateur ») : pour tracer début et fin une seule fois. */
  private readonly recording = new Set<string>();
  private unsubscribe: (() => void) | undefined;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ChatAccess) private readonly chat: ChatAccess,
    @Inject(RealtimeServer) private readonly realtime: RealtimeServer,
    @Inject(PresenceService) private readonly presence: PresenceService,
    @Inject(IceService) private readonly ice: IceService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.unsubscribe = this.presence.onDeviceChange((e) => this.onDeviceChange(e));
    // Appels restés ouverts lors d'un arrêt du serveur : clôturés (aucun média ne peut avoir survécu).
    await this.prisma.call.updateMany({
      where: { status: 'RINGING' },
      data: { status: 'MISSED', endedAt: new Date() },
    });
    await this.prisma.call.updateMany({
      where: { status: 'ACTIVE' },
      data: { status: 'ENDED', endedAt: new Date() },
    });
  }

  onModuleDestroy(): void {
    this.unsubscribe?.();
    for (const t of [...this.ringTimers.values(), ...this.graceTimers.values()]) clearTimeout(t);
  }

  // ───────────────────────────── Lecture ─────────────────────────────

  async history(userId: string): Promise<Call[]> {
    const rows = await this.prisma.call.findMany({
      where: { participants: { some: { userId } } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: callInclude,
    });
    return rows.map((r) => this.toCall(r, userId));
  }

  /**
   * Appels en cours dans les conversations dont l'utilisateur est membre actif (même s'il n'a pas
   * été invité : membre ajouté après le début, appel refusé ou quitté) : il peut les rejoindre.
   */
  async ongoing(userId: string): Promise<Call[]> {
    const rows = await this.prisma.call.findMany({
      where: {
        status: { in: [...ONGOING] },
        conversation: { members: { some: { userId, leftAt: null } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: callInclude,
    });
    return rows.map((r) => this.toCall(r, userId));
  }

  async get(userId: string, callId: string): Promise<Call> {
    const row = await this.requireVisible(userId, callId);
    return this.toCall(row, userId);
  }

  // ───────────────────────────── Cycle de vie ─────────────────────────────

  async start(auth: AuthContext, conversationId: string, type: CallType): Promise<CallSession> {
    await this.chat.requireMember(auth.userId, conversationId);
    const ongoing = await this.prisma.call.findFirst({
      where: { conversationId, status: { in: [...ONGOING] } },
      select: { id: true },
    });
    if (ongoing) {
      throw new ConflictException({
        message: 'Un appel est déjà en cours dans cette conversation',
        details: { callId: ongoing.id },
      });
    }
    const memberIds = await this.chat.activeMemberIds(conversationId);
    if (memberIds.length < 2) throw new BadRequestException('Personne à appeler dans cette conversation');

    const peer = this.ice.peerConfig();
    const now = new Date();
    const call = await this.prisma.call.create({
      data: {
        conversationId,
        initiatorId: auth.userId,
        type,
        participants: {
          create: memberIds.map((userId) =>
            userId === auth.userId
              ? {
                  userId,
                  deviceId: auth.deviceId,
                  status: 'JOINED' as const,
                  peerId: peer.peerId,
                  joinedAt: now,
                }
              : { userId, status: 'INVITED' as const },
          ),
        },
      },
      include: callInclude,
    });
    await this.log(call.id, auth.userId, 'created', { type });
    this.armRingTimer(call.id);
    for (const userId of memberIds.filter((id) => id !== auth.userId)) {
      this.realtime.toUsers([userId], SocketEvent.CallIncoming, { call: this.toCall(call, userId) });
    }
    return this.session(call, auth.userId, peer);
  }

  /** Rejoindre (ou accepter) ; rejoindre à nouveau depuis le même appareil renouvelle l'identifiant de pair. */
  async join(auth: AuthContext, callId: string): Promise<CallSession> {
    const call = await this.requireOngoing(auth.userId, callId);
    const mine = call.participants.find((p) => p.userId === auth.userId);
    if (mine?.status === 'JOINED' && mine.deviceId !== auth.deviceId) {
      throw new ConflictException('Vous participez déjà à cet appel depuis un autre appareil');
    }
    const joined = call.participants.filter((p) => p.status === 'JOINED' && p.userId !== auth.userId).length;
    if (joined + 1 > this.env.CALL_MAX_PARTICIPANTS) {
      throw new ConflictException(`Appel complet (${this.env.CALL_MAX_PARTICIPANTS} participants au plus)`);
    }

    const peer = this.ice.peerConfig();
    const now = new Date();
    await this.prisma.callParticipant.upsert({
      where: { callId_userId: { callId, userId: auth.userId } },
      create: {
        callId,
        userId: auth.userId,
        deviceId: auth.deviceId,
        status: 'JOINED',
        peerId: peer.peerId,
        joinedAt: now,
      },
      update: { deviceId: auth.deviceId, status: 'JOINED', peerId: peer.peerId, joinedAt: now, leftAt: null },
    });
    if (call.status === 'RINGING') {
      this.clearRingTimer(callId);
      await this.prisma.call.update({ where: { id: callId }, data: { status: 'ACTIVE', startedAt: now } });
    }
    this.cancelGrace(callId, auth.userId);
    await this.log(callId, auth.userId, 'joined');

    const updated = await this.load(callId);
    await this.broadcast(updated, SocketEvent.CallAccepted);
    this.toJoined(updated, auth.userId, SocketEvent.CallParticipantJoined, {
      callId,
      userId: auth.userId,
      peerId: peer.peerId,
    });
    return this.session(updated, auth.userId, peer);
  }

  async reject(auth: AuthContext, callId: string): Promise<void> {
    const call = await this.requireOngoing(auth.userId, callId);
    const mine = call.participants.find((p) => p.userId === auth.userId);
    if (!mine || mine.status !== 'INVITED') throw new ConflictException('Aucune invitation en attente');
    await this.prisma.callParticipant.update({
      where: { callId_userId: { callId, userId: auth.userId } },
      data: { status: 'REJECTED' },
    });
    await this.log(callId, auth.userId, 'rejected');
    const updated = await this.load(callId);
    await this.broadcast(updated, SocketEvent.CallRejected);
    // Plus personne à attendre et personne n'a décroché : l'appel est refusé.
    const stillInvited = updated.participants.some((p) => p.status === 'INVITED');
    if (updated.status === 'RINGING' && !stillInvited) await this.finish(updated, 'rejected');
  }

  async leave(auth: AuthContext, callId: string): Promise<void> {
    const call = await this.requireOngoing(auth.userId, callId);
    const mine = call.participants.find((p) => p.userId === auth.userId);
    if (!mine || mine.status !== 'JOINED') throw new ConflictException('Vous ne participez pas à cet appel');
    await this.markLeft(call, auth.userId);
  }

  /**
   * Raccrocher : met fin à l'appel pour tous dans une conversation privée ou pour l'initiateur ;
   * sinon (membre d'un groupe), équivaut à quitter.
   */
  async end(auth: AuthContext, callId: string): Promise<void> {
    const call = await this.requireOngoing(auth.userId, callId);
    const mine = call.participants.find((p) => p.userId === auth.userId);
    if (!mine || mine.status !== 'JOINED') throw new ConflictException('Vous ne participez pas à cet appel');
    if (call.conversation?.type === 'DIRECT' || call.initiatorId === auth.userId) {
      await this.log(callId, auth.userId, 'ended');
      await this.finish(call, call.status === 'RINGING' ? 'missed' : 'ended');
    } else {
      await this.markLeft(call, auth.userId);
    }
  }

  /** Relaie l'état des médias (micro, caméra, écran) aux autres participants. */
  async mediaState(auth: AuthContext, callId: string, media: MediaState): Promise<void> {
    const call = await this.requireOngoing(auth.userId, callId);
    const mine = call.participants.find((p) => p.userId === auth.userId);
    if (!mine || mine.status !== 'JOINED') throw new ConflictException('Vous ne participez pas à cet appel');
    // Début et fin d'enregistrement : tracés dans le journal de l'appel.
    const key = `${callId}:${auth.userId}`;
    if (media.recording !== this.recording.has(key)) {
      if (media.recording) this.recording.add(key);
      else this.recording.delete(key);
      await this.log(callId, auth.userId, media.recording ? 'recording_started' : 'recording_stopped');
    }
    this.toJoined(call, auth.userId, SocketEvent.CallMediaState, { callId, userId: auth.userId, media });
  }

  // ───────────────────────────── Interne ─────────────────────────────

  private async markLeft(call: CallRow, userId: string): Promise<void> {
    this.cancelGrace(call.id, userId);
    await this.prisma.callParticipant.update({
      where: { callId_userId: { callId: call.id, userId } },
      data: { status: 'LEFT', leftAt: new Date(), peerId: null },
    });
    await this.log(call.id, userId, 'left');
    const updated = await this.load(call.id);
    this.toJoined(updated, userId, SocketEvent.CallParticipantLeft, {
      callId: call.id,
      userId,
      peerId: null,
    });
    const remaining = updated.participants.filter((p) => p.status === 'JOINED').length;
    if (updated.status === 'RINGING' && remaining === 0) await this.finish(updated, 'missed');
    else if (updated.status === 'ACTIVE' && remaining < 2) await this.finish(updated, 'empty');
    else await this.broadcast(updated, SocketEvent.CallAccepted);
  }

  private async finish(call: CallRow, reason: EndReason): Promise<void> {
    this.clearRingTimer(call.id);
    for (const key of this.recording) if (key.startsWith(`${call.id}:`)) this.recording.delete(key);
    const status = reason === 'missed' ? 'MISSED' : reason === 'rejected' ? 'REJECTED' : 'ENDED';
    const now = new Date();
    const ended = await this.prisma.call.updateMany({
      where: { id: call.id, status: { in: [...ONGOING] } },
      data: { status, endedAt: now },
    });
    if (ended.count === 0) return; // déjà terminé (événements concurrents)
    await this.prisma.callParticipant.updateMany({
      where: { callId: call.id, status: 'JOINED' },
      data: { status: 'LEFT', leftAt: now, peerId: null },
    });
    await this.log(call.id, null, `finished:${reason}`);
    this.realtime.toUsers(this.audience(call), SocketEvent.CallEnded, { callId: call.id, reason });
  }

  private armRingTimer(callId: string): void {
    const timer = setTimeout(() => {
      this.ringTimers.delete(callId);
      void this.load(callId)
        .then((call) => (call.status === 'RINGING' ? this.finish(call, 'missed') : undefined))
        .catch((err: unknown) =>
          this.logger.error('Expiration de sonnerie', err instanceof Error ? err.stack : err),
        );
    }, this.env.CALL_RING_TIMEOUT_SECONDS * 1000);
    timer.unref();
    this.ringTimers.set(callId, timer);
  }

  private clearRingTimer(callId: string): void {
    const t = this.ringTimers.get(callId);
    if (t) clearTimeout(t);
    this.ringTimers.delete(callId);
  }

  /** Appareil hors ligne : il quitte les appels en cours après un délai de grâce, sauf s'il revient. */
  private onDeviceChange(e: { userId: string; deviceKey: string; online: boolean }): void {
    if (e.online) {
      for (const [key, t] of this.graceTimers) {
        if (key.endsWith(`|${e.userId}|${e.deviceKey}`)) {
          clearTimeout(t);
          this.graceTimers.delete(key);
        }
      }
      return;
    }
    // Session sans appareil enregistré : aucune participation ne peut lui être rattachée.
    if (e.deviceKey.startsWith('session:')) return;
    void this.prisma.callParticipant
      .findMany({
        where: {
          userId: e.userId,
          deviceId: e.deviceKey,
          status: 'JOINED',
          call: { status: { in: [...ONGOING] } },
        },
        select: { callId: true },
      })
      .then((rows) => {
        for (const { callId } of rows) {
          const key = `${callId}|${e.userId}|${e.deviceKey}`;
          const timer = setTimeout(() => {
            this.graceTimers.delete(key);
            if (this.presence.isDeviceKeyOnline(e.userId, e.deviceKey)) return;
            void this.load(callId)
              .then((call) => {
                const p = call.participants.find((x) => x.userId === e.userId);
                return p?.status === 'JOINED' &&
                  p.deviceId === e.deviceKey &&
                  ONGOING.includes(call.status as never)
                  ? this.markLeft(call, e.userId)
                  : undefined;
              })
              .catch((err: unknown) =>
                this.logger.error('Départ après déconnexion', err instanceof Error ? err.stack : err),
              );
          }, this.env.CALL_DISCONNECT_GRACE_SECONDS * 1000);
          timer.unref();
          this.graceTimers.set(key, timer);
        }
      })
      // Sans ce gestionnaire, une erreur de la base ici serait un rejet non intercepté (arrêt du processus).
      .catch((err: unknown) =>
        this.logger.error('Suivi de la déconnexion', err instanceof Error ? err.stack : err),
      );
  }

  private cancelGrace(callId: string, userId: string): void {
    for (const [key, t] of this.graceTimers) {
      if (key.startsWith(`${callId}|${userId}|`)) {
        clearTimeout(t);
        this.graceTimers.delete(key);
      }
    }
  }

  private load(callId: string): Promise<CallRow> {
    return this.prisma.call.findUniqueOrThrow({ where: { id: callId }, include: callInclude });
  }

  /** Appel visible : participant (historique) ou membre actif de la conversation ; 404 sinon. */
  private async requireVisible(userId: string, callId: string): Promise<CallRow> {
    const row = await this.prisma.call.findUnique({ where: { id: callId }, include: callInclude });
    const allowed =
      row &&
      (row.participants.some((p) => p.userId === userId) ||
        row.conversation?.members.some((m) => m.userId === userId));
    if (!row || !allowed) throw new NotFoundException('Appel introuvable');
    return row;
  }

  private async requireOngoing(userId: string, callId: string): Promise<CallRow> {
    const row = await this.requireVisible(userId, callId);
    if (!row.conversationId) throw new NotFoundException('Appel introuvable');
    await this.chat.requireMember(userId, row.conversationId).catch(() => {
      throw new NotFoundException('Appel introuvable');
    });
    if (!ONGOING.includes(row.status as never)) throw new ConflictException('Cet appel est terminé');
    return row;
  }

  /** Membres actifs de la conversation et participants de l'appel. */
  private audience(call: CallRow): string[] {
    return [
      ...new Set([
        ...(call.conversation?.members.map((m) => m.userId) ?? []),
        ...call.participants.map((p) => p.userId),
      ]),
    ];
  }

  /** Diffuse l'état de l'appel à chacun (les identifiants de pair sont masqués pour les non-participants). */
  private async broadcast(call: CallRow, event: string): Promise<void> {
    for (const userId of this.audience(call))
      this.realtime.toUsers([userId], event, { call: this.toCall(call, userId) });
  }

  private toJoined(call: CallRow, exceptUserId: string, event: string, payload: object): void {
    const targets = call.participants
      .filter((p) => p.status === 'JOINED' && p.userId !== exceptUserId)
      .map((p) => p.userId);
    this.realtime.toUsers(targets, event, payload);
  }

  private session(call: CallRow, userId: string, peer: CallSession['peer']): CallSession {
    return {
      call: this.toCall(call, userId),
      peer,
      iceServers: this.ice.iceServers(userId),
      maxParticipants: this.env.CALL_MAX_PARTICIPANTS,
    };
  }

  private toCall(row: CallRow, viewerId: string): Call {
    const viewerJoined = row.participants.some((p) => p.userId === viewerId && p.status === 'JOINED');
    const otherMember = row.conversation?.members.find((m) => m.userId !== viewerId);
    const title =
      row.conversation?.type === 'GROUP'
        ? (row.conversation.title ?? 'Groupe')
        : otherMember
          ? toUserRef(otherMember.user).fullName
          : toUserRef(row.initiator).fullName;
    return {
      id: row.id,
      conversationId: row.conversationId,
      title,
      type: row.type,
      status: row.status,
      topology: row.topology,
      initiator: toUserRef(row.initiator),
      participants: row.participants.map((p) => ({
        user: toUserRef(p.user),
        status: p.status,
        peerId: viewerJoined && p.status === 'JOINED' ? p.peerId : null,
        joinedAt: p.joinedAt?.toISOString() ?? null,
        leftAt: p.leftAt?.toISOString() ?? null,
      })),
      createdAt: row.createdAt.toISOString(),
      startedAt: row.startedAt?.toISOString() ?? null,
      endedAt: row.endedAt?.toISOString() ?? null,
    };
  }

  private async log(callId: string, actorId: string | null, type: string, payload?: Prisma.InputJsonValue) {
    await this.prisma.callEvent.create({
      data: { callId, actorId, type, ...(payload !== undefined ? { payload } : {}) },
    });
  }
}
