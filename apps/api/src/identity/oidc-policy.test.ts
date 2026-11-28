import { identityPolicySchema } from '@instiora/shared';
import { describe, expect, it } from 'vitest';
import { readOidcIdentity } from './oidc-policy.js';

const tenantId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const personalTenantId = '9188040d-6c67-4c5b-b112-36a304b66dad';
const oid = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const policy = identityPolicySchema.parse({
  google: { enabled: true },
  microsoft: { enabled: true, allowedTenantIds: [tenantId] },
  allowedEmailDomains: ['college.edu'],
});
const google = { iss: 'https://accounts.google.com', sub: 'google-1', email: 'User@college.edu', email_verified: true };
const microsoft = { iss: `https://login.microsoftonline.com/${tenantId}/v2.0`, sub: 'ms-1', tid: tenantId, oid };

describe('OIDC identity policy', () => {
  it('requires an approved and matching Google Workspace domain and a verified email when hd is present', () => {
    expect(readOidcIdentity('google', { ...google, hd: 'college.edu' }, policy)).toMatchObject({
      subject: 'google-1', email: 'user@college.edu', institutional: true, lookupEmail: 'user@college.edu',
    });
    expect(readOidcIdentity('google', google, policy)).toMatchObject({ institutional: false });
    for (const invalid of [
      { hd: 'other.edu' }, { hd: 'other.edu', email: 'user@other.edu' }, { hd: 'college.edu', email_verified: 'true' },
      { hd: 'college.edu', email: undefined }, { hd: null }, { hd: '' },
    ]) {
      expect(readOidcIdentity('google', { ...google, ...invalid }, policy)).toBeUndefined();
    }
  });

  it('never treats a Microsoft username or unverified email as proof of the institutional address', () => {
    expect(readOidcIdentity('microsoft', {
      ...microsoft, preferred_username: 'user@college.edu', upn: 'user@college.edu', xms_edov: true,
    }, policy)).toMatchObject({ tenantId, subject: oid, institutional: true });
    expect(readOidcIdentity('microsoft', { ...microsoft, email: 'user@college.edu' }, policy)?.lookupEmail)
      .toBeUndefined();
    expect(readOidcIdentity('microsoft', { ...microsoft, email: 'User@college.edu', xms_edov: true }, policy))
      .toMatchObject({ email: 'user@college.edu', lookupEmail: 'user@college.edu' });
  });

  it('keeps Microsoft work and personal tenants distinct and rejects an unlisted work tenant', () => {
    expect(readOidcIdentity('microsoft', { ...microsoft, oid: undefined }, policy)).toBeUndefined();
    expect(readOidcIdentity('microsoft', { ...microsoft, iss: 'https://login.microsoftonline.com/common/v2.0' }, policy))
      .toBeUndefined();
    expect(readOidcIdentity('microsoft', microsoft, { ...policy, microsoft: { enabled: true, allowedTenantIds: [] } }))
      .toBeUndefined();
    expect(readOidcIdentity('microsoft', {
      ...microsoft, iss: `https://login.microsoftonline.com/${personalTenantId}/v2.0`, tid: personalTenantId,
      email: 'user@college.edu', xms_edov: true,
    }, policy)).toMatchObject({ tenantId: personalTenantId, institutional: false, lookupEmail: undefined });
  });
});
