import { type IpcChannel, type IpcResponse, ipcContract, isIpcChannel } from '@bureau/shared';
import type { z } from 'zod';

/** Requête après validation (valeurs normalisées par le schéma). */
type ParsedRequest<C extends IpcChannel> = z.output<(typeof ipcContract)[C]['request']>;

export type IpcHandlers = {
  [C in IpcChannel]: (req: ParsedRequest<C>) => Promise<IpcResponse<C>> | IpcResponse<C>;
};

export class IpcRejectedError extends Error {
  constructor(
    public readonly reason: 'untrusted_sender' | 'unknown_channel' | 'invalid_payload' | 'invalid_response',
  ) {
    super(`IPC refusé : ${reason}`);
    this.name = 'IpcRejectedError';
  }
}

/**
 * Point d'entrée unique des requêtes renderer → main, indépendant d'Electron (donc testable) :
 *  1. vérifie que l'émetteur est bien la fenêtre de l'application (pas une page tierce) ;
 *  2. n'accepte que les canaux déclarés dans le contrat partagé ;
 *  3. valide la charge utile, puis la réponse, avec les schémas zod du contrat.
 */
export function createIpcDispatcher(handlers: IpcHandlers, isTrustedSender: (senderUrl: string) => boolean) {
  return async (senderUrl: string, channel: unknown, payload: unknown): Promise<unknown> => {
    if (!isTrustedSender(senderUrl)) throw new IpcRejectedError('untrusted_sender');
    if (!isIpcChannel(channel)) throw new IpcRejectedError('unknown_channel');

    const contract = ipcContract[channel];
    const req = contract.request.safeParse(payload);
    if (!req.success) throw new IpcRejectedError('invalid_payload');

    const handler = handlers[channel] as (r: unknown) => unknown;
    const res = contract.response.safeParse(await handler(req.data));
    if (!res.success) throw new IpcRejectedError('invalid_response');
    return res.data;
  };
}

/** Une URL d'émetteur est fiable si elle provient du serveur de dev configuré ou du bundle local. */
export function makeSenderCheck(devServerUrl: string | undefined, rendererFileUrl: string) {
  return (senderUrl: string): boolean => {
    if (devServerUrl) {
      try {
        return new URL(senderUrl).origin === new URL(devServerUrl).origin;
      } catch {
        return false;
      }
    }
    return senderUrl.split(/[?#]/)[0] === rendererFileUrl;
  };
}
