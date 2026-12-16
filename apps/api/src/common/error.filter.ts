import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { ApiErrorBody, ErrorCode } from '@otr/contracts';
import { AppError } from './app-error.js';

const HTTP_TO_CODE: Record<number, ErrorCode> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'INVALID_STATE_TRANSITION',
  413: 'FILE_REJECTED',
  429: 'RATE_LIMITED',
};

/** Turns every error into the standard contract. Never leaks stack traces or internals. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('ErrorFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const correlationId = String(res.getHeader('x-correlation-id') ?? req.headers['x-correlation-id'] ?? '');

    let status = 500;
    let body: ApiErrorBody['error'] = {
      code: 'INTERNAL_ERROR',
      message: 'Something went wrong. Please try again.',
      correlationId,
    };

    if (exception instanceof AppError) {
      status = exception.status;
      body = { code: exception.code, message: exception.message, details: exception.details, correlationId };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      body = { code: HTTP_TO_CODE[status] ?? 'INTERNAL_ERROR', message: exception.message, correlationId };
    }

    if (status >= 500) {
      this.logger.error(`${req.method} ${req.url} failed [${correlationId}]`, (exception as Error)?.stack);
    }
    res.status(status).json({ error: body } satisfies ApiErrorBody);
  }
}
