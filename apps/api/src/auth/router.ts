import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  type AuthUser,
} from '@instiora/shared';
import { Router, type RequestHandler } from 'express';
import { AppError } from '../errors.js';
import {
  type AuthDependencies,
  getInstitute,
  publicUser,
  requirePasswordLogin,
  type SessionDependencies,
  writeAudit,
} from './context.js';
import { changePassword, loginWithPassword, requestPasswordReset, resetPassword } from './credentials.js';
import { createOpaqueToken, hashPassword } from './crypto.js';
import { clearSessionCookies, logoutSession, readAuthenticatedUser, rotateSession, setSessionCookies } from './session.js';

function parseBody<T>(schema: {
  safeParse(input: unknown): { success: true; data: T } | { success: false };
}, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Enter valid values and try again.');
  }
  return result.data;
}

export function createRequireAuth(
  deps: SessionDependencies,
  { allowPasswordChangeRequired = false }: { allowPasswordChangeRequired?: boolean } = {},
): RequestHandler {
  return async (req, res, next) => {
    const { user } = await readAuthenticatedUser(deps, req);
    if (user.mustChangePassword && !allowPasswordChangeRequired) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your password to continue.');
    }
    res.locals.user = publicUser(user);
    next();
  };
}

export const requireExpectedActor: RequestHandler = (req, res, next) => {
  const expectedActor = req.get('X-Instiora-Actor');
  const { id, role } = res.locals.user as AuthUser;
  if (expectedActor !== undefined && expectedActor !== `${id}:${role}`) {
    throw new AppError(409, 'SESSION_CHANGED', 'Your account changed. Review the current account before continuing.');
  }
  next();
};

export async function createAuthRouter(deps: AuthDependencies) {
  const router = Router();
  const dummyHash = await hashPassword(createOpaqueToken());
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/methods', async (_req, res) => {
    const institute = await getInstitute(deps);
    res.json({
      passwordLoginEnabled: institute.settings.passwordLoginEnabled,
      instituteName: institute.name,
    });
  });

  router.post('/login', async (req, res) => {
    let body: ReturnType<typeof loginSchema.parse>;
    try {
      await requirePasswordLogin(deps);
      body = parseBody(loginSchema, req.body);
    } catch (error) {
      if (error instanceof AppError) {
        await writeAudit(deps, res, 'login_failed');
      }
      throw error;
    }
    const { user, cookies } = await loginWithPassword(deps, res, body, dummyHash);
    setSessionCookies(res, deps.secureCookies, cookies);
    res.json({ user: publicUser(user) });
  });

  router.post('/refresh', async (req, res) => {
    const { user, cookies } = await rotateSession(deps, req, res);
    setSessionCookies(res, deps.secureCookies, cookies);
    res.json({ user: publicUser(user) });
  });

  router.get('/me', createRequireAuth(deps, { allowPasswordChangeRequired: true }), (_req, res) => {
    res.json({ user: res.locals.user });
  });

  router.post('/logout', async (req, res) => {
    await logoutSession(deps, req, res);
    clearSessionCookies(res, deps.secureCookies);
    res.sendStatus(204);
  });

  router.post('/change-password', async (req, res) => {
    await requirePasswordLogin(deps);
    const { user, cookies } = await changePassword(deps, req, res, parseBody(changePasswordSchema, req.body));
    setSessionCookies(res, deps.secureCookies, cookies);
    res.json({ user: publicUser(user) });
  });

  router.post('/forgot-password', async (req, res) => {
    await requirePasswordLogin(deps);
    const { email } = parseBody(forgotPasswordSchema, req.body);
    await requestPasswordReset(deps, email);
    res.sendStatus(204);
  });

  router.post('/reset-password', async (req, res) => {
    await requirePasswordLogin(deps);
    const { token, newPassword } = parseBody(resetPasswordSchema, req.body);
    await resetPassword(deps, res, token, newPassword);
    clearSessionCookies(res, deps.secureCookies);
    res.sendStatus(204);
  });

  return router;
}
