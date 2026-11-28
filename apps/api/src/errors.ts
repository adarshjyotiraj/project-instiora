import type { ErrorRequestHandler, RequestHandler } from 'express';

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, 'NOT_FOUND', 'This endpoint does not exist.'));
};

export function handleErrors(captureError: (error: unknown, requestId: string) => void): ErrorRequestHandler {
  return (error: unknown, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const details = error instanceof AppError ? error : httpBodyError(error);
    const requestId = String(res.locals.requestId);
    if (!details || details.status >= 500) {
      req.log.error({ requestId, code: details?.code ?? 'INTERNAL_ERROR' }, 'Request failed');
      if (!details) captureError(error, requestId);
    }
    res.status(details?.status ?? 500).json({
      error: {
        code: details?.code ?? 'INTERNAL_ERROR',
        message: details?.message ?? 'Something went wrong. Try again.',
        requestId,
      },
    });
  };
}

function httpBodyError(error: unknown): AppError | undefined {
  if (!error || typeof error !== 'object' || !('type' in error)) return undefined;
  switch (error.type) {
    case 'entity.parse.failed':
      return new AppError(400, 'INVALID_JSON', 'The request body must be valid JSON.');
    case 'entity.too.large':
      return new AppError(413, 'PAYLOAD_TOO_LARGE', 'The request body exceeds the size limit.');
    case 'encoding.unsupported':
    case 'charset.unsupported':
      return new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'The request body encoding is unsupported.');
    case 'request.aborted':
    case 'request.size.invalid':
      return new AppError(400, 'INVALID_BODY', 'The request body is incomplete.');
  }
}
