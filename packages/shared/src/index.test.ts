import { describe, expect, it } from 'vitest';
import {
  attendanceSummary, changePasswordSchema, feePending, identityPolicySchema, isAtRisk, loginSchema,
  subjectsBelowAttendanceThreshold,
} from './index.js';

describe('shared business rules', () => {
  it('counts only marked lectures and reports extra lectures separately', () => {
    expect(attendanceSummary([
      { status: 'Present' }, { status: 'Absent' }, { status: 'NotMarked' }, { status: 'NoLecture' },
      { status: 'Present', isExtra: true }, { status: 'NoLecture', isExtra: true },
    ])).toEqual({
      attended: 1, missed: 1, total: 2, percentage: 50,
      extra: { attended: 1, missed: 0, total: 1, percentage: 100 },
    });
  });

  it('omits subjects without a percentage and does not warn at 75%', () => {
    expect(attendanceSummary([]).percentage).toBeNull();
    expect(subjectsBelowAttendanceThreshold([null, 74.99, 75, 80, 0])).toBe(2);
  });

  it('counts reversals towards the balance and requires both conditions for at-risk status', () => {
    const pending = feePending(10_000, [{ amount: 6_000 }, { amount: 2_000, reversalOf: 'payment-1' }]);
    expect(pending).toBe(6_000);
    expect(feePending(10_000, [{ amount: 11_000 }])).toBe(-1_000);
    expect(isAtRisk(74.99, pending)).toBe(true);
    expect(isAtRisk(75, pending)).toBe(false);
    expect(isAtRisk(50, 0)).toBe(false);
    expect(isAtRisk(null, pending)).toBe(false);
  });
});

describe('shared auth contracts', () => {
  it('normalizes usernames while preserving exact passwords', () => {
    expect(loginSchema.parse({ identifier: '  Alice ', password: ' exact password ', portal: 'student' }))
      .toEqual({ identifier: 'alice', password: ' exact password ', portal: 'student' });
    expect(loginSchema.safeParse({ identifier: { $ne: '' }, password: 'secret' }).success).toBe(false);
    expect(changePasswordSchema.safeParse({ currentPassword: 'temp', newPassword: 'abc' }).success).toBe(false);
  });

  it('defaults personal addresses to students and both OIDC methods to disabled', () => {
    expect(identityPolicySchema.parse({})).toEqual({
      passwordLoginEnabled: true, google: { enabled: false }, microsoft: { enabled: false, allowedTenantIds: [] },
      allowedEmailDomains: [], personalEmailRoles: ['student'], inviteTtlDays: 7,
    });
  });
});
