import { randomUUID } from 'node:crypto';
import cors from 'cors';
import express, { type ErrorRequestHandler, type RequestHandler, type Router } from 'express';
import mongoSanitize from 'express-mongo-sanitize';
import { rateLimit, type Store } from 'express-rate-limit';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import type { ApiConfig } from './env.js';
import { AppError, handleErrors, notFound } from './errors.js';

interface AppDependencies {
  config: ApiConfig;
  auth: Router;
  academics?: Router;
  logger: Logger;
  checkReadiness: () => Promise<boolean>;
  createRateLimitStore: (kind: string) => Store;
  captureError?: (error: unknown, requestId: string) => void;
  auditRejectedLogin?: (requestId: string) => Promise<void>;
}

export function createApp(deps: AppDependencies) {
  const app = express();
  const origins = new Set(deps.config.WEB_ORIGINS);
  app.disable('x-powered-by');
  app.set('trust proxy', deps.config.TRUST_PROXY_HOPS);
  app.use(pinoHttp({
    logger: deps.logger,
    genReqId: () => randomUUID(),
    wrapSerializers: false,
    serializers: {
      req: (req) => ({ id: req.id, method: req.method, path: req.url?.split('?', 1)[0] }),
      res: (res) => ({ statusCode: res.statusCode }),
      err: (error) => ({ type: error?.name }),
    },
  }));
  app.use((req, res, next) => {
    res.locals.requestId = req.id;
    res.setHeader('X-Request-Id', String(req.id));
    next();
  });
  app.use(helmet({
    strictTransportSecurity: deps.config.NODE_ENV === 'production' ? undefined : false,
  }));
  app.use(cors({
    origin(origin, callback) {
      callback(null, Boolean(origin && origins.has(origin)));
    },
    credentials: true,
    exposedHeaders: ['X-Request-Id'],
  }));

  app.get('/healthz', (_req, res) => { res.set('Cache-Control', 'no-store').json({ status: 'ok' }); });
  app.get('/readyz', async (_req, res) => {
    const ready = await deps.checkReadiness().catch(() => false);
    res.set('Cache-Control', 'no-store').status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'unavailable' });
  });

  app.post('/api/auth/login', (_req, res, next) => {
    res.locals.loginAttempt = true;
    next();
  });
  const auditLoginRejection: ErrorRequestHandler = async (error, _req, res, next) => {
    if (res.locals.loginAttempt) await deps.auditRejectedLogin?.(String(res.locals.requestId));
    next(error);
  };

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('Origin');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && (
      (origin && !origins.has(origin)) || (req.get('Sec-Fetch-Site') === 'cross-site' && !origin)
    )) {
      throw new AppError(403, 'ORIGIN_FORBIDDEN', 'This site may not make changes to your session.');
    }
    next();
  });
  app.use(auditLoginRejection);

  const authLimiter = (kind: string, limit: number, windowMs: number) => rateLimit({
    windowMs,
    limit,
    store: deps.createRateLimitStore(kind),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler(_req, _res, next) {
      next(new AppError(429, 'RATE_LIMITED', 'Too many attempts. Try again later.'));
    },
  });

  const auth = express.Router();
  auth.post('/login', authLimiter('login', 15, 15 * 60_000));
  auth.post('/forgot-password', authLimiter('forgot-password', 8, 15 * 60_000));
  auth.post('/reset-password', authLimiter('reset-password', 12, 15 * 60_000));
  auth.post('/change-password', authLimiter('change-password', 12, 15 * 60_000));
  auth.post('/refresh', authLimiter('refresh', 120, 60_000));
  auth.use(express.json({ limit: '16kb', strict: true }));
  const rejectInvalidKeys: RequestHandler = (req, _res, next) => {
    // Express 5 exposes req.query through a getter. Inspect values without mutating it.
    if (mongoSanitize.has(req.body) || mongoSanitize.has(req.query)) {
      throw new AppError(400, 'INVALID_KEYS', 'The request contains unsupported field names.');
    }
    next();
  };
  auth.use(rejectInvalidKeys);
  auth.use(auditLoginRejection);
  auth.use(deps.auth);

  app.use('/api/auth', auth);
  if (deps.academics) {
    app.use('/api/academics', express.json({ limit: '32kb', strict: true }), rejectInvalidKeys, deps.academics);
  }
  app.use(notFound);
  app.use(handleErrors(deps.captureError ?? (() => {})));
  return app;
}
