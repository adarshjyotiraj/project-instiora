import { once } from 'node:events';
import { loadEnvironment, parseEnv } from './env.js';
import { createRuntime } from './runtime.js';

async function main() {
  const config = parseEnv(loadEnvironment());
  const runtime = await createRuntime(config);
  const server = runtime.app.listen(config.PORT, '0.0.0.0');
  try {
    await once(server, 'listening');
  } catch (error) {
    await runtime.close();
    throw error;
  }
  runtime.logger.info({ port: config.PORT }, 'Instiora API listening');

  async function shutdown() {
    const force = setTimeout(() => process.exit(1), 15_000).unref();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtime.close();
    clearTimeout(force);
  }

  process.once('SIGTERM', () => { void shutdown(); });
  process.once('SIGINT', () => { void shutdown(); });
}

main().catch((error: unknown) => {
  const message = error instanceof Error && error.message.startsWith('Invalid API configuration')
    ? error.message : 'API startup failed. Check the port and the MongoDB and Redis configuration.';
  console.error(message);
  process.exitCode = 1;
});
