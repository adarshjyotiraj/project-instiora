import type { AuthUser, LearningAttachment, LearningAttachmentKind } from '@instiora/shared';
import type { ClientSession, Types } from 'mongoose';
import { recordId, requireRecord } from '../academics/access.js';
import { AppError } from '../errors.js';
import { learningScopeStrings } from './access.js';
import type { LearningClassIds } from './models.js';
import type { LearningAttachments } from './uploads.js';

type Attachable = LearningClassIds & { _id: Types.ObjectId; attachments: LearningAttachment[] };

function attachmentsUnavailable() {
  return new AppError(503, 'LEARNING_UPLOADS_UNAVAILABLE', 'File storage is unavailable.');
}

export async function replaceLearningAttachments(
  attachments: LearningAttachments | undefined,
  actor: AuthUser,
  kind: LearningAttachmentKind,
  row: Attachable,
  attachmentIds: string[] | undefined,
  session: ClientSession,
  assignmentId?: Types.ObjectId,
) {
  if (attachmentIds === undefined || (!row.attachments.length && !attachmentIds.length)) return row.attachments;
  if (!attachments) throw attachmentsUnavailable();
  const scope = learningScopeStrings(row);
  const target = kind === 'submission'
    ? { ...scope, kind, assignmentId: requireRecord(assignmentId ?? null, 'Assignment').toHexString() }
    : { ...scope, kind };
  return attachments.replace({
    uploaderId: actor.id, target, resourceId: row._id.toHexString(), attachmentIds, session,
  });
}

export async function downloadLearningAttachment(
  attachments: LearningAttachments | undefined,
  kind: LearningAttachmentKind,
  row: Attachable,
  id: string,
) {
  const attachmentId = recordId(id).toHexString();
  requireRecord(row.attachments.find(({ id }) => id === attachmentId) ?? null, 'Attachment');
  if (!attachments) throw attachmentsUnavailable();
  return attachments.download({ kind, resourceId: row._id.toHexString(), attachmentId });
}
