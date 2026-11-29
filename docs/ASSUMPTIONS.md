# Instiora assumptions

## Phase 0

- The requested `Instiora` workspace is a fresh repository for the phased implementation. The adjacent `Instiora ERP` checkout is a separate legacy project. No data or source migration is part of Phase 0.
- One institute is configured per deployment through `TENANT_INSTITUTE_ID`. Tenant-aware collections and indexes support future tenant routing. Clients cannot select a tenant through a request field or header.
- Password login starts enabled. Google and Microsoft start disabled. The default personal-email policy is `student`, and the default invite lifetime is seven days. Provider configuration and invite redemption begin in Phase 1B.
- Usernames and email addresses are trimmed, case-insensitive, and unique per institute. Email is optional. Email recovery requires a stored email address and configured SMTP delivery. The staged student profile will store guardian information as record fields.
- Temporary passwords are at least 12 characters. The first administrator must choose a new password on sign-in. The development seed can bootstrap a disposable demo institute and preserves accounts it previously seeded. Its credentials are public test fixtures, and the command refuses `NODE_ENV=production`.
- A newer password-reset request supersedes prior links. A delayed email from an earlier request can arrive with a superseded link. Recovery responses are generic to avoid revealing whether an address has an account.
- Phase 0 expects both portals and the API to share a browser origin in Compose. Native development uses each Vite server’s same-origin proxy. The portals share a browser session on the same hostname. The two API instances run the same code and share session and limiter state in MongoDB and Redis.
- Attendance is undefined when no classes have a `Present` or `Absent` record. A missing percentage does not trigger a below-75% warning. Extra lectures have a separate attendance summary. Fees use integer minor currency units and reversals use positive amounts deducted from paid totals. The at-risk rule requires a measured attendance percentage below 75% and a positive pending balance.
- The supplied Compose configuration is for localhost development with a single-node MongoDB replica set. Production requires an HTTPS ingress, private services with managed credentials, a persistent transaction-capable MongoDB deployment, a shared Redis instance, and an SMTP server.

## Phase 1

- A term has inclusive start and end dates. Administrators can change the range if it still covers all saved extra lectures, attendance, marks, and explicit enrollment or class boundaries. An earlier term start also has to preserve non-overlapping enrollment and class periods. The current term is the one with the latest start date among terms covering the institute's current date. Institute time uses `INSTITUTE_TIME_ZONE`, which defaults to `Asia/Kolkata`. Student views open on the current term by default. Their term picker lists terms in which they are enrolled.
- An enrollment connects a student to a specific term, batch, and subject. Administrators maintain the current batch on the student's profile. Each enrollment keeps its original batch for academic history. A timetable slot assigns one teacher to that combination. Teachers access records for their assigned slots. Enrollments and recurring slots use an inclusive start and an optional exclusive end. A blank start follows the term's start date. A boundary change must preserve eligibility for previously saved attendance and marks. A student can have several non-overlapping enrollment periods for a subject in one term, including a later return to the same batch.
- A regular slot recurs on a weekday while it is active. The weekly student timetable shows the schedule as of today for the current term, the first day for a future term, or the last day for a past term. Use day attendance to see the schedule on a specific earlier date. An extra lecture is a dated slot. A scheduled class without a saved attendance record appears as `NotMarked`. `NoLecture` records a scheduled class that did not take place. Dates without scheduled classes show an empty schedule.
- Regular and extra attendance are reported separately. Subject warnings and the administrator's attendance chart use regular attendance. The batch percentage weights each marked student-class record equally.
- A mark belongs to a student, slot, assessment title, and assessment date. The assessment date must fall within the term and the student's enrollment window. A recurring slot must also be active on that date. Editing the score or maximum updates that mark and records an audit entry when the value changes.
- Students can update their mobile number and address. Administrators set enrollment, profile identifiers and guardian details. Academic account creation issues a temporary password and requires the recipient to change it at first sign-in.

## Phase 1B

- The Google Workspace path uses a verified email whose approved domain matches the `hd` claim. Google accounts without an `hd` claim use the invite and personal-role policy. Microsoft organizational identities need an allowed tenant ID. Initial matching by email also needs an allowed domain and `xms_edov: true`. An eligible Microsoft invite can be used when the provider omits its email claim.
- An invite is secret bearer proof. Deliver printed codes in person or send them to a channel the administrator trusts for that user. A configured provider validates the recipient's account, and the user's registered address can differ from that provider identity. Users with no email can receive a printed or SMS invite or use an administrator-issued password.
- Provider sign-in uses HTTPS in production. Native localhost ports may differ, as cookies are scoped by host. Both portals and the provider callback use the same hostname and protocol. Production email delivery uses SMTP and SMS invite delivery uses Twilio when configured.
- A provider can be linked once per user. Linking an extra method requires a recent reauthentication proof and a new OIDC round trip. A new user record comes from academic setup or CSV registration. Registration without a password is appropriate when an account will use institutional auto-linking or an invite.
- Provider reauthentication requires a fresh, signed `auth_time` claim. A Google user may need to sign out of their existing Google session before retrying. This behavior was verified against a test provider. Live Google and Microsoft accounts require institute client credentials for verification.

## Phase 2

- Fee amounts are entered in INR and stored as integer paise. An offline payment can cover part or all of an installment. Each reversal offsets the entire original payment and generates its own PDF receipt. Receipt numbers are sequential within the institute across payments and reversals.
- A fee structure provides editable defaults for the title and installment schedule when issuing a demand. Issued demands keep their schedule independently. An administrator can correct a demand before a payment is recorded.
- The at-risk list uses regular attendance and fee balances for the selected term. A student with no marked regular classes has no measured percentage. Extra lecture attendance remains separate.
- An installment may produce one upcoming alert within three calendar days of its due date and one overdue alert after the due date while its balance is positive. Scheduled scans run in the institute's time zone. Attendance alerts are triggered when the measured regular percentage for a subject crosses below 75%.
- In-app alerts are available to matching audiences. External alerts require a delivery provider and opt-in. Browser push is enrolled per browser and account. Email and push prompt the recipient to open the portal, where their session controls access to the details.
- Leave requests are assigned to the teacher of a qualifying enrolled class within the requested date range. Published notices and calendar items have immutable content. Create a new publication to issue a correction.

## Phase 3

- Learning resources are shared within one term, batch, and subject. Eligibility follows the class membership on the institute's current date, clamped to the first or last term day for future and past terms.
- A student can revise one submission per assignment until it is graded. Work submitted after the due date is marked late and remains available for grading. The student sees feedback once the grade is saved.
- Each learning record supports up to ten 25 MiB attachments. Storage is optional for text-only use. Upload grants expire after ten minutes. Unattached uploads expire after 24 hours. Downloads expire after one minute and are served as attachments.
- A student can message an assigned teacher or institute support staff. Staff access to student recipients follows their role and class assignment. Grievances begin in the administrator queue, and assigned staff can read and reply to the ticket.

## Phase 4

- Transport, library, gallery, and QR attendance start enabled for each institute. Transport and library additionally require an active per-student record. A missing service record means inactive. Disabling access preserves existing settings and data for when the module or service is reactivated.
- Each student can have one assigned pickup stop. The vehicle, route and stop must all be active to show pickup details. A book copy is held while a reservation is reserved or collected. A cancellation or return releases the copy. Students can cancel their own uncollected reservations.
- Only administrators publish gallery albums. Uploaded photos use JPEG, PNG or WebP and require alternative text. The college directory is available after sign-in. Website, logo, and social URLs use HTTPS.
- A teacher can accept QR scans for today's scheduled class in a ten-minute window. The displayed token changes every 25 seconds. Closing and reopening a window invalidates earlier codes and preserves the one-scan limit for that class and date. Students use the browser camera. The teacher can adjust attendance in the class register.

## Phase 5

- The administrator's aggregate attendance counts can lag a write by up to 30 seconds. The shared Redis cache is keyed by institute and term, and the API reads MongoDB if the cache is unavailable. Teacher, student and at-risk calculations read from MongoDB on request.
- Role changes apply to other active staff portal accounts. Student accounts keep their original role and academic history. Reassign or retire upcoming teacher slots before changing a teacher's role. A Google link created before role-change support may need a fresh Google sign-in to verify whether it belongs to Google Workspace.
- The audit viewer exposes selected event fields to institute administrators. Institute-specific guidance should define how long audit records, request logs, and coordinated MongoDB and object-storage snapshots are retained.
- Browser accessibility coverage uses axe WCAG A/AA checks and keyboard navigation on representative portal screens, including narrow-screen reflow. The k6 run uses a seeded API fixture. Deployment-specific identity, endpoint, and recovery checks are in the runbook and deployment guide.
