import { z } from 'zod';

export const roles = ['student', 'teacher', 'admin', 'staff'] as const;
export const roleSchema = z.enum(roles);
export type Role = z.infer<typeof roleSchema>;
export const roleChangeSchema = z.object({ role: roleSchema.exclude(['student']) }).strict();

export const oidcProviderNames = ['google', 'microsoft'] as const;
export const oidcProviderNameSchema = z.enum(oidcProviderNames);
export type OidcProviderName = z.infer<typeof oidcProviderNameSchema>;
export const signInMethodNameSchema = z.enum(['password', ...oidcProviderNames]);
export type SignInMethodName = z.infer<typeof signInMethodNameSchema>;

const domain = z.string().trim().toLowerCase().regex(
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
  'Enter a domain such as college.edu',
);

export const identityPolicySchema = z.object({
  passwordLoginEnabled: z.boolean().default(true),
  google: z.object({ enabled: z.boolean().default(false) }).strict().default({}),
  microsoft: z.object({
    enabled: z.boolean().default(false),
    allowedTenantIds: z.array(z.string().uuid().toLowerCase()).max(100).default([]),
  }).strict().default({}),
  allowedEmailDomains: z.array(domain).max(100).default([]),
  personalEmailRoles: z.array(roleSchema).max(4).default(['student']),
  inviteTtlDays: z.number().int().min(1).max(30).default(7),
}).strict();

export type IdentityPolicy = z.infer<typeof identityPolicySchema>;

export const usernameSchema = z.string().trim().toLowerCase().regex(
  /^[a-z0-9][a-z0-9._-]{2,63}$/,
  'Use 3 to 64 letters, numbers, dots, underscores or hyphens',
);

export const normalizedEmailSchema = z.string().trim().toLowerCase().max(254).email();
const existingPassword = z.string().min(1, 'Enter your password').max(128);
export const reauthenticatePasswordSchema = z.object({ password: existingPassword }).strict();
export const newPasswordSchema = z.string().min(12, 'Use at least 12 characters').max(128);

export const loginSchema = z.object({
  identifier: z.string().trim().toLowerCase().min(1, 'Enter your username or email').max(254),
  password: existingPassword,
  portal: z.enum(['student', 'staff']).optional(),
}).strict();

export const changePasswordSchema = z.object({
  currentPassword: existingPassword,
  newPassword: newPasswordSchema,
}).strict();

export const forgotPasswordSchema = z.object({ email: normalizedEmailSchema }).strict();

export const resetPasswordSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'The password reset link is invalid'),
  newPassword: newPasswordSchema,
}).strict();

export const authUserSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  role: roleSchema,
  mustChangePassword: z.boolean(),
});

export type AuthUser = z.infer<typeof authUserSchema>;

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).strict();
