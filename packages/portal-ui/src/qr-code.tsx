import { QRCodeCanvas } from "qrcode.react";

export default function AttendanceCode({ token }: { token: string }) {
  return <QRCodeCanvas value={token} size={352} marginSize={4} level="M" role="img" aria-label="Attendance QR code"
    className="h-auto max-w-full rounded-md border border-border" />;
}
