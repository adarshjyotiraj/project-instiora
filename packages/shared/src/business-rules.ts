export const attendanceStatuses = ['Present', 'Absent', 'NotMarked', 'NoLecture'] as const;
export type AttendanceStatus = typeof attendanceStatuses[number];
export const ATTENDANCE_THRESHOLD = 75;

type AttendanceEntry = { status: AttendanceStatus; isExtra?: boolean };
type AttendanceCounts = { attended: number; missed: number };

export function attendanceSummary(records: readonly AttendanceEntry[]) {
  const regular: AttendanceCounts = { attended: 0, missed: 0 };
  const extra: AttendanceCounts = { attended: 0, missed: 0 };

  for (const record of records) {
    const counts = record.isExtra ? extra : regular;
    if (record.status === 'Present') counts.attended++;
    if (record.status === 'Absent') counts.missed++;
  }

  return attendanceSummaryFromCounts(regular, extra);
}

export function attendanceSummaryFromCounts(regular: AttendanceCounts, extra: AttendanceCounts) {
  return { ...calculatePercentage(regular), extra: calculatePercentage(extra) };
}

function calculatePercentage(counts: AttendanceCounts) {
  const total = counts.attended + counts.missed;
  return { ...counts, total, percentage: total === 0 ? null : (counts.attended / total) * 100 };
}

export function isBelowAttendanceThreshold(percentage: number | null): boolean {
  return percentage !== null && percentage < ATTENDANCE_THRESHOLD;
}

export function subjectsBelowAttendanceThreshold(percentages: readonly (number | null)[]): number {
  return percentages.filter(isBelowAttendanceThreshold).length;
}

// All amounts are integer minor currency units. Reversal amounts are positive.
type PaymentAmount = { amount: number; reversalOf?: string | null };

export function feePending(total: number, payments: readonly PaymentAmount[]): number {
  const paid = payments.reduce((sum, payment) => {
    return sum + (payment.reversalOf ? -payment.amount : payment.amount);
  }, 0);
  return total - paid;
}

export function isAtRisk(overallAttendance: number | null, pendingFees: number): boolean {
  return isBelowAttendanceThreshold(overallAttendance) && pendingFees > 0;
}
