import { normalizedEmailSchema, type IdentityPolicy, type OidcProviderName } from '@instiora/shared';
import { z } from 'zod';

const tenantIdSchema = z.string().uuid().toLowerCase();
export const microsoftPersonalTenant = '9188040d-6c67-4c5b-b112-36a304b66dad';

export interface OidcIdentity {
  provider: OidcProviderName;
  subject: string;
  tenantId?: string;
  email: string | undefined;
  institutional: boolean;
  lookupEmail: string | undefined;
}

export function readOidcIdentity(
  provider: OidcProviderName,
  claims: Record<string, unknown>,
  policy: IdentityPolicy,
): OidcIdentity | undefined {
  const subject = provider === 'google' ? claims.sub : tenantIdSchema.safeParse(claims.oid).data;
  if (!policy[provider]?.enabled || typeof subject !== 'string' || subject.length === 0 || subject.length > 255) {
    return;
  }
  const email = normalizedEmailSchema.safeParse(claims.email).data;
  const domain = email?.split('@').at(-1);
  const allowedDomain = domain !== undefined && policy.allowedEmailDomains.includes(domain);

  if (provider === 'google') {
    if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') return;
    const verifiedEmail = claims.email_verified === true ? email : undefined;
    if (claims.hd === undefined) {
      return { provider, subject, email: verifiedEmail, institutional: false, lookupEmail: undefined };
    }
    if (typeof claims.hd !== 'string' || claims.hd.toLowerCase() !== domain || !allowedDomain || !verifiedEmail) return;
    return { provider, subject, email: verifiedEmail, institutional: true, lookupEmail: verifiedEmail };
  }

  const tenantId = tenantIdSchema.safeParse(claims.tid).data;
  if (!tenantId || claims.iss !== `https://login.microsoftonline.com/${tenantId}/v2.0`) return;
  const institutional = tenantId !== microsoftPersonalTenant;
  if (institutional && !policy.microsoft.allowedTenantIds.includes(tenantId)) return;
  return {
    provider, subject, tenantId, institutional,
    email: claims.xms_edov === true || claims.email_verified === true ? email : undefined,
    lookupEmail: institutional && allowedDomain && claims.xms_edov === true ? email : undefined,
  };
}
