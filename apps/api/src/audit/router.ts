import { auditPageQuerySchema, roleSchema, type AcademicPage, type AuditEntry } from '@instiora/shared';
import { Router } from 'express';
import { pageOffset, parse, requireRole } from '../academics/access.js';
import type { SessionDependencies } from '../auth/context.js';
import { createRequireAuth, requireExpectedActor } from '../auth/router.js';

const auditProjection = {
  _id: 1, event: 1, occurredAt: 1, userId: 1, entityId: 1, studentId: 1, requestId: 1, previousRole: 1, newRole: 1,
} as const;

export function createAuditRouter(deps: SessionDependencies) {
  const router = Router();
  const { instituteId, models: { AuditLog } } = deps;

  router.get('/', createRequireAuth(deps), requireExpectedActor, async (req, res) => {
    requireRole(res, 'admin');
    const { page, limit, event } = parse(auditPageQuerySchema, req.query);
    const filter = { instituteId, ...(event && { event }) };
    const [rows, total] = await Promise.all([
      AuditLog.find(filter, auditProjection).sort({ occurredAt: -1, _id: -1 }).skip(pageOffset({ page, limit })).limit(limit).lean(),
      AuditLog.countDocuments(filter),
    ]);
    const items = rows.map((row): AuditEntry => ({
      id: row._id.toHexString(),
      event: row.event,
      occurredAt: row.occurredAt.toISOString(),
      userId: row.userId?.toHexString(),
      entityId: row.entityId?.toHexString(),
      studentId: row.studentId?.toHexString(),
      requestId: row.requestId,
      ...(row.event === 'identity_role_changed' && {
        previousRole: roleSchema.safeParse(row.previousRole).data,
        newRole: roleSchema.safeParse(row.newRole).data,
      }),
    }));
    const response: AcademicPage<AuditEntry> = { items, page, limit, total };
    res.json(response);
  });

  return router;
}
