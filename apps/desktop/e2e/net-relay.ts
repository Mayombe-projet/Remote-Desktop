import { createServer, connect, type Server, type Socket } from 'node:net';

/**
 * Relais TCP placé entre UNE application et l'API, pour simuler de vraies coupures réseau :
 *  - `cut()`     : connexions en cours rompues, nouvelles connexions refusées (réseau tombé) ;
 *  - `deafen()`  : les requêtes atteignent le serveur mais ses réponses sont perdues ;
 *  - `restore()` : le réseau revient.
 * Le reste (PeerServer, WebRTC, autre application) n'est pas affecté.
 */
export class NetRelay {
  private server: Server | null = null;
  private readonly links = new Set<Socket>();
  private mode: 'pass' | 'down' | 'deaf' = 'pass';

  constructor(
    private readonly targetPort: number,
    private readonly targetHost = 'localhost',
  ) {}

  async start(): Promise<number> {
    const server = createServer((client) => {
      if (this.mode === 'down') {
        client.destroy();
        return;
      }
      const upstream = connect(this.targetPort, this.targetHost);
      this.links.add(client).add(upstream);
      const close = () => {
        client.destroy();
        upstream.destroy();
        this.links.delete(client);
        this.links.delete(upstream);
      };
      client.on('data', (d) => upstream.write(d));
      upstream.on('data', (d) => {
        if (this.mode === 'pass') client.write(d);
      });
      for (const s of [client, upstream]) {
        s.on('error', close);
        s.on('close', close);
      }
    });
    this.server = server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Relais : adresse inconnue');
    return address.port;
  }

  cut(): void {
    this.mode = 'down';
    for (const s of this.links) s.destroy();
    this.links.clear();
  }

  deafen(): void {
    this.mode = 'deaf';
  }

  restore(): void {
    this.mode = 'pass';
  }

  async close(): Promise<void> {
    this.cut();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }
}
