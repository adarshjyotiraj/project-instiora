import { z } from 'zod';
import { paginationSchema, type Role } from './identity.js';

export const auditEventLabels = {
  attendance_updated: 'Attendance updated',
  login: 'Signed in',
  login_failed: 'Sign-in failed',
  logout: 'Signed out',
  mark_updated: 'Marks updated',
  password_change_failed: 'Password change failed',
  password_changed: 'Password changed',
  password_reset: 'Password reset',
  refresh_reuse: 'Session token reuse detected',
  identity_linked: 'Sign-in method linked',
  identity_link_failed: 'Linking a sign-in method failed',
  identity_unlinked: 'Sign-in method unlinked',
  identity_unlink_failed: 'Unlinking a sign-in method failed',
  identity_reauthenticated: 'Identity verified again',
  identity_reauth_failed: 'Identity reverification failed',
  identity_policy_changed: 'Sign-in policy changed',
  identity_invite_issued: 'Invite issued',
  identity_invite_reissued: 'Invite reissued',
  identity_invite_revoked: 'Invite revoked',
  identity_registration_csv: 'CSV registrations imported',
  identity_password_reset: 'Password reset by administrator',
  identity_email_changed: 'Sign-in email changed',
  identity_role_changed: 'Account role changed',
  fee_demand_created: 'Fee demand created',
  fee_demand_updated: 'Fee demand updated',
  fee_payment_recorded: 'Fee payment recorded',
  fee_payment_reversed: 'Fee payment reversed',
  fee_instructions_updated: 'Payment instructions updated',
  fee_structure_created: 'Fee structure created',
  fee_structure_updated: 'Fee structure updated',
  campus_publication_published: 'Campus notice published',
  campus_leave_submitted: 'Leave request submitted',
  campus_leave_reviewed: 'Leave request reviewed',
  campus_syllabus_updated: 'Syllabus updated',
  campus_grievance_submitted: 'Grievance submitted',
  campus_grievance_triaged: 'Grievance triaged',
  campus_grievance_replied: 'Grievance reply sent',
  learning_assignment_created: 'Assignment created',
  learning_assignment_updated: 'Assignment updated',
  learning_submission_saved: 'Submission saved',
  learning_submission_graded: 'Submission graded',
  learning_material_created: 'Study material created',
  learning_material_updated: 'Study material updated',
  learning_lesson_plan_created: 'Lesson plan created',
  learning_lesson_plan_updated: 'Lesson plan updated',
  learning_content_created: 'LMS content created',
  learning_content_updated: 'LMS content updated',
  campus_module_updated: 'Campus module updated',
  campus_service_updated: 'Student service updated',
  institute_directory_updated: 'Institute directory updated',
  library_book_created: 'Library book created',
  library_book_updated: 'Library book updated',
  library_reservation_created: 'Library reservation created',
  library_reservation_updated: 'Library reservation updated',
  gallery_album_created: 'Gallery album created',
  gallery_album_updated: 'Gallery album updated',
  gallery_photo_added: 'Gallery photo added',
  gallery_photo_removed: 'Gallery photo removed',
} as const;

export type AuditEvent = keyof typeof auditEventLabels;
export const auditEvents = Object.keys(auditEventLabels) as AuditEvent[];
export const auditPageQuerySchema = paginationSchema.extend({
  event: z.custom<AuditEvent>(
    (value) => typeof value === 'string' && Object.hasOwn(auditEventLabels, value),
    'Choose a valid audit event.',
  ).optional(),
});

export interface AuditEntry {
  id: string;
  event: AuditEvent;
  occurredAt: string;
  userId?: string;
  entityId?: string;
  studentId?: string;
  requestId?: string;
  previousRole?: Role;
  newRole?: Role;
}
