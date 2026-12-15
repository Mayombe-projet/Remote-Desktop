import { Injectable } from '@nestjs/common';
import type { Server } from 'socket.io';

export const userRoom = (userId: string) => `user:${userId}`;
export const sessionRoom = (sessionId: string) => `session:${sessionId}`;
export const deviceRoom = (deviceId: string) => `device:${deviceId}`;

/**
 * Point d'émission unique vers les clients. Les services métier n'accèdent jamais directement
 * au serveur Socket.IO : ils ciblent des utilisateurs, jamais des rooms arbitraires.
 */
@Injectable()
export class RealtimeServer {
  private server: Server | null = null;

  attach(server: Server): void {
    this.server = server;
  }

  toUsers(userIds: Iterable<string>, event: string, payload: unknown): void {
    const rooms = [...new Set(userIds)].map(userRoom);
    if (this.server && rooms.length > 0) this.server.to(rooms).emit(event, payload);
  }

  /** Cible des appareils précis (ex. demande de consentement affichée sur l'ordinateur contrôlé). */
  toDevices(deviceIds: Iterable<string>, event: string, payload: unknown): void {
    const rooms = [...new Set(deviceIds)].map(deviceRoom);
    if (this.server && rooms.length > 0) this.server.to(rooms).emit(event, payload);
  }

  disconnectSessions(sessionIds: string[]): void {
    for (const id of sessionIds) this.server?.in(sessionRoom(id)).disconnectSockets(true);
  }
}
