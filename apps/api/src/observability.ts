import * as Sentry from '@sentry/node';
import pino from 'pino';
import type { ApiConfig } from './env.js';

export function createLogger(config: ApiConfig) {
  return pino({ level: config.LOG_LEVEL, base: { service: 'instiora-api' } });
}

export function configureErrorReporting(config: ApiConfig) {
  if (config.SENTRY_DSN) {
    Sentry.init({
      dsn: config.SENTRY_DSN,
      environment: config.NODE_ENV,
      defaultIntegrations: false,
      sendDefaultPii: false,
      beforeSend(event) {
        // Keep error class and stack information while excluding secrets from exception messages.
        event.message = undefined;
        event.request = undefined;
        for (const exception of event.exception?.values ?? []) exception.value = undefined;
        return event;
      },
    });
  }
  return {
    capture(error: unknown, requestId: string) {
      if (config.SENTRY_DSN) Sentry.captureException(error, { tags: { requestId } });
    },
    async close() {
      if (config.SENTRY_DSN) await Sentry.close(2_000);
    },
  };
}
