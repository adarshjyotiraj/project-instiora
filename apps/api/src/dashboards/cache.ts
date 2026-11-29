import type { Types } from 'mongoose';
import { z } from 'zod';

const attendanceTtlSeconds = 30;
const count = z.number().int().nonnegative().safe();
const counts = z.object({ attended: count, missed: count }).strict();
const attendanceCounts = z.object({ regular: counts, extra: counts }).strict();
const attendanceSnapshot = z.object({
  overall: attendanceCounts,
  batches: z.record(z.string().regex(/^[a-f0-9]{24}$/), attendanceCounts),
}).strict();

export type DashboardAttendanceCounts = z.infer<typeof attendanceCounts>;
export type DashboardAttendanceSnapshot = z.infer<typeof attendanceSnapshot>;

interface CacheStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, expiry: 'EX', seconds: number): Promise<unknown>;
}

interface AttendanceScope {
  instituteId: Types.ObjectId;
  termId: Types.ObjectId;
}

export function createDashboardCache(store: CacheStore, onFailure?: (operation: 'read' | 'write') => void) {
  return {
    async attendance(
      { instituteId, termId }: AttendanceScope,
      load: () => Promise<DashboardAttendanceSnapshot>,
    ): Promise<DashboardAttendanceSnapshot> {
      const key = `instiora:dashboards:v1:attendance:${instituteId.toHexString()}:${termId.toHexString()}`;
      let raw: string | null;
      try {
        raw = await store.get(key);
      } catch {
        onFailure?.('read');
        return load();
      }

      if (raw !== null) {
        try {
          const parsed = attendanceSnapshot.safeParse(JSON.parse(raw));
          if (parsed.success) return parsed.data;
        } catch {
          // A malformed value is repopulated from MongoDB.
        }
      }

      const fresh = await load();
      try {
        await store.set(key, JSON.stringify(fresh), 'EX', attendanceTtlSeconds);
      } catch {
        onFailure?.('write');
      }
      return fresh;
    },
  };
}

export type DashboardCache = ReturnType<typeof createDashboardCache>;
