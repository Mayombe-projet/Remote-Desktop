import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { Server, ServerOptions } from 'socket.io';

/** Adaptateur Socket.IO : CORS restrictif et limites de taille des messages. */
export class ConfiguredIoAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly corsOrigins: string[],
  ) {
    super(app);
  }

  override createIOServer(port: number, options?: Partial<ServerOptions>): Server {
    const configured: Partial<ServerOptions> = {
      ...options,
      cors: { origin: this.corsOrigins, credentials: false },
      maxHttpBufferSize: 64 * 1024,
    };
    // La signature Nest attend ServerOptions complet ; socket.io complète lui-même les valeurs par défaut.
    return super.createIOServer(port, configured as ServerOptions) as Server;
  }
}
