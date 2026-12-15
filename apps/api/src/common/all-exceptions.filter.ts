import { randomUUID } from 'node:crypto';
import { type ApiErrorBody, ErrorCode } from '@bureau/shared';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

const STATUS_TO_CODE: Partial<Record<number, ErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.VALIDATION_FAILED,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHENTICATED,
  [HttpStatus.FORBIDDEN]: ErrorCode.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.CONFLICT]: ErrorCode.CONFLICT,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.RATE_LIMITED,
  [HttpStatus.SERVICE_UNAVAILABLE]: ErrorCode.UNAVAILABLE,
};

/**
 * Gestion centralisée des erreurs : toutes les réponses d'erreur suivent `ApiErrorBody`.
 * Les erreurs inattendues sont journalisées avec un identifiant de corrélation mais leur
 * détail n'est jamais renvoyé au client.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const requestId = (req.headers['x-request-id'] as string | undefined) ?? randomUUID();

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: ApiErrorBody = { error: { code: ErrorCode.INTERNAL, message: 'Erreur interne', requestId } };

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse();
      const message =
        typeof response === 'string'
          ? response
          : typeof response === 'object' && 'message' in response
            ? String((response as { message: unknown }).message)
            : exception.message;
      const details =
        typeof response === 'object' && 'details' in response
          ? (response as { details: unknown }).details
          : undefined;
      body = {
        error: {
          code: STATUS_TO_CODE[status] ?? ErrorCode.INTERNAL,
          message,
          requestId,
          ...(details ? { details } : {}),
        },
      };
    } else {
      this.logger.error(
        `[${requestId}] ${req.method} ${req.url}`,
        exception instanceof Error ? exception.stack : exception,
      );
    }

    res.status(status).json(body);
  }
}
