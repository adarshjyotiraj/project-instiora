import { parseArgs } from 'node:util';
import { loadEnvironment, parseEnv } from '../env.js';
import { createAuthModels } from '../models/auth.js';
import { connectMongo } from '../runtime.js';
import { bootstrapFirstAdmin, BootstrapError } from './bootstrap.js';

async function main() {
  const options = parseArgs({
    options: {
      'institute-name': { type: 'string' },
      name: { type: 'string' },
      username: { type: 'string' },
      email: { type: 'string' },
      help: { type: 'boolean' },
    },
  }).values;
  if (options.help) {
    console.log('pnpm admin:create --institute-name <institute> --name <admin> --username <username> [--email <email>]');
    console.log('Provide the temporary password through BOOTSTRAP_ADMIN_PASSWORD.');
    return;
  }

  const environment = loadEnvironment();
  const config = parseEnv(environment);
  if (!options['institute-name'] || !options.name || !options.username || !environment.BOOTSTRAP_ADMIN_PASSWORD) {
    throw new BootstrapError('Provide --institute-name, --name, --username and BOOTSTRAP_ADMIN_PASSWORD.');
  }

  const connection = await connectMongo(config.MONGODB_URI);
  try {
    const models = createAuthModels(connection);
    await models.initialize();
    const admin = await bootstrapFirstAdmin(models, {
      instituteId: config.TENANT_INSTITUTE_ID,
      instituteName: options['institute-name'],
      displayName: options.name,
      username: options.username,
      email: options.email,
      password: environment.BOOTSTRAP_ADMIN_PASSWORD,
    });
    console.log('Administrator created for ' + admin.username + '. The first sign-in requires a new password.');
  } finally {
    await connection.close();
  }
}

main().catch((error: unknown) => {
  const visible = error instanceof BootstrapError ||
    (error instanceof Error && error.message.startsWith('Invalid API configuration'));
  console.error(visible ? error.message : 'Administrator creation failed. Check the command and database configuration.');
  process.exitCode = 1;
});
