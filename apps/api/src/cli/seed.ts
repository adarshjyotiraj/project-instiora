import { loadEnvironment, parseEnv } from '../env.js';
import { createAuthModels } from '../models/auth.js';
import { connectMongo } from '../runtime.js';
import { assertSeedAllowed, seedDemoData, SeedDisabledError } from './demo-data.js';

async function main() {
  const environment = loadEnvironment();
  assertSeedAllowed(environment.NODE_ENV);
  const config = parseEnv(environment);
  const connection = await connectMongo(config.MONGODB_URI);
  try {
    const models = createAuthModels(connection);
    await models.initialize();
    await seedDemoData(models, config.TENANT_INSTITUTE_ID, config.NODE_ENV, config.INSTITUTE_TIME_ZONE);
    console.log('Development accounts are available. See the README for usernames.');
  } finally {
    await connection.close();
  }
}

main().catch((error: unknown) => {
  const visible = error instanceof SeedDisabledError ||
    (error instanceof Error && error.message.startsWith('Invalid API configuration'));
  console.error(visible ? error.message : 'Development seed failed. Check the database configuration.');
  process.exitCode = 1;
});
