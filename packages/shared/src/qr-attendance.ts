import { z } from 'zod';

export const qrScanSchema = z.object({
  token: z.string().max(768).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, 'Scan a valid attendance QR code.'),
}).strict();

export interface QrAttendanceSession {
  token: string;
  expiresAt: string;
  codeExpiresAt: string;
  codeExpiresInMs: number;
}

export interface QrAttendanceState {
  date: string;
  session: QrAttendanceSession | null;
}

export interface QrAttendanceReceipt {
  slotId: string;
  date: string;
  subjectName: string;
  status: 'Present';
}
