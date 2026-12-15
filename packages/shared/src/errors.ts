/** Codes d'erreur stables, partagés entre l'API, la passerelle temps réel et le client. */
export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  UNAVAILABLE: 'UNAVAILABLE',
  INTERNAL: 'INTERNAL',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Corps d'erreur renvoyé par toutes les routes REST et les accusés Socket.IO. */
export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    /** Identifiant de corrélation, présent dans les logs serveur. */
    requestId?: string;
    details?: unknown;
  };
}
