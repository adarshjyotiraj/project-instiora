import {
  learningAttachmentIdsSchema, learningUploadCreateSchema, type AcademicPage, type AuthUser,
  type LearningAttachment, type LearningPendingSubmission, type LearningUploadForm, type LearningUploadTarget,
} from "@instiora/shared";
import { useQuery } from "@tanstack/react-query";
import { academicRequest, type ApiRequestOptions } from "./auth-api";

export function learningRequest<T>(user: AuthUser, path: string, options?: ApiRequestOptions) {
  return academicRequest<T>(user, `/api/v1/learning/${path}`, options);
}

export const learningKey = (user: AuthUser) => ["learning", user.id] as const;

export function useLearningQuery<T>(user: AuthUser, path: string, enabled = true) {
  return useQuery({
    queryKey: [...learningKey(user), path],
    queryFn: ({ signal }) => learningRequest<T>(user, path, { signal }),
    enabled,
  });
}

export function usePendingLearning(user: AuthUser, page = 1) {
  return useLearningQuery<AcademicPage<LearningPendingSubmission>>(user, `assignments/pending-submissions?page=${page}`);
}

export async function saveLearningFiles(
  user: AuthUser, target: LearningUploadTarget, existing: LearningAttachment[], files: File[],
) {
  const existingIds = existing.map(({ id }) => id);
  if (files.length + existingIds.length > 10) throw new Error("Choose at most 10 attachments.");
  const inputs = files.map((file) => ({ file, input: learningUploadCreateSchema.parse({
    target, filename: file.name, contentType: file.type || "application/octet-stream", bytes: file.size,
  }) }));
  const uploadedIds: string[] = [];
  for (const { file, input } of inputs) {
    const { uploadId, url, fields } = await learningRequest<LearningUploadForm>(user, "uploads", { method: "POST", body: input });
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    form.append("file", file);
    let uploaded: Response;
    try {
      uploaded = await fetch(url, { method: "POST", credentials: "omit", body: form });
    } catch {
      throw new Error(`Could not upload ${input.filename}. Check your connection and try again.`);
    }
    if (!uploaded.ok) throw new Error(`Storage did not accept ${input.filename}. Try again.`);
    await learningRequest(user, `uploads/${uploadId}/complete`, { method: "POST" });
    uploadedIds.push(uploadId);
  }
  return learningAttachmentIdsSchema.parse([...existingIds, ...uploadedIds]);
}
