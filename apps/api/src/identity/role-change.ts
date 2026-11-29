import type { IdentityPolicy, OidcProviderName, Role } from '@instiora/shared';
import type { ClientSession, Types } from 'mongoose';
import { byId, hasUpcomingClass, todayInTimeZone, upcomingSlotFilter, type AcademicDependencies } from '../academics/access.js';
import { AppError } from '../errors.js';
import type { AuthProviderLink, User } from '../models/auth.js';
import { providerEnabled } from './methods.js';
import { microsoftPersonalTenant } from './oidc-policy.js';

function isPersonal(link: AuthProviderLink): boolean | undefined {
  if (link.provider === 'google') return link.institutional === undefined ? undefined : !link.institutional;
  return link.tenantId ? link.tenantId === microsoftPersonalTenant : undefined;
}

export function requireRoleSignIn(target: User, role: Role, policy: IdentityPolicy, configured: ReadonlySet<OidcProviderName>) {
  const allowsPersonal = policy.personalEmailRoles.includes(role);
  if (!allowsPersonal && target.authProviders.some((link) => isPersonal(link) !== false)) {
    throw new AppError(409, 'ROLE_SIGN_IN_POLICY',
      'Remove personal sign-in methods and have the account verify any unclassified provider links before changing this role.');
  }

  if (policy.passwordLoginEnabled && target.passwordHash) return;
  const canSignInWithProvider = target.authProviders.some((link) => {
    if (!providerEnabled(policy, configured, link.provider)) return false;
    const personal = isPersonal(link);
    if (personal === undefined) return false;
    if (personal) return allowsPersonal;
    if (link.provider === 'microsoft') return !!link.tenantId && policy.microsoft.allowedTenantIds.includes(link.tenantId);
    const domain = link.email?.split('@').at(-1);
    return !!domain && policy.allowedEmailDomains.includes(domain);
  });
  if (!canSignInWithProvider) {
    throw new AppError(409, 'LAST_SIGN_IN_METHOD', 'Set up an enabled sign-in method for this account before changing its role.');
  }
}

export async function requireNoUpcomingClasses(
  { academics, instituteId, timeZone }: AcademicDependencies, teacherId: Types.ObjectId, session: ClientSession,
) {
  const today = todayInTimeZone(timeZone);
  const terms = await academics.Term.find({ instituteId, endsOn: { $gte: today } }).select('startsOn endsOn').session(session).lean();
  const termsById = byId(terms);
  const slots = await academics.TimetableSlot.find({
    instituteId, teacherId, termId: { $in: terms.map(({ _id }) => _id) }, ...upcomingSlotFilter(today),
  }).select('termId weekday activeFrom inactiveFrom extraDate').session(session).lean();
  if (slots.some((slot) => {
    const term = termsById.get(slot.termId.toString());
    return term && hasUpcomingClass(slot, term, today);
  })) {
    throw new AppError(409, 'ACTIVE_TEACHER_ASSIGNMENTS', 'Reassign or retire this teacher’s upcoming timetable slots before changing their role.');
  }
}
