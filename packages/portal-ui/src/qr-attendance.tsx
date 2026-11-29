import { type AcademicTeacherDashboard, type AuthUser, type QrAttendanceReceipt, type QrAttendanceSession, type QrAttendanceState } from "@instiora/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, CameraOff, CheckCheck, QrCode, ScanLine, Square } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useId, useState } from "react";
import { formatDate, LoadState, PageHeading, Pagination, useAcademicQuery } from "./academic-ui";
import { academicRequest, errorMessage } from "./auth-api";
import { Button, ErrorNotice, StatusNotice } from "./controls";
import type { PortalPage, PortalPageProps } from "./workspace";

const CameraScanner = lazy(() => import("./qr-camera"));
const AttendanceCode = lazy(() => import("./qr-code"));
const endpoint = "/api/v1/campus/qr";

function RotatingCode({ session }: { session: QrAttendanceSession }) {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const timeout = window.setTimeout(() => setExpired(true), session.codeExpiresInMs);
    return () => window.clearTimeout(timeout);
  }, [session.codeExpiresInMs]);

  if (expired) return <StatusNotice>Refreshing the attendance code…</StatusNotice>;
  return (
    <div className="grid justify-items-start gap-3">
      <Suspense fallback={<StatusNotice>Preparing the QR code…</StatusNotice>}>
        <AttendanceCode token={session.token} />
      </Suspense>
      <p className="text-sm text-muted-foreground">Ask students to scan this code from the Student Portal. The code refreshes automatically.</p>
    </div>
  );
}

function TeacherWindow({ user, slotId, date }: { user: AuthUser; slotId: string; date: string }) {
  const queryClient = useQueryClient();
  const queryKey = ["portal", user.id, "qr-attendance", slotId, date];
  const path = endpoint + "/slots/" + slotId + "/session";
  const state = useQuery({
    queryKey,
    queryFn: ({ signal }) => academicRequest<QrAttendanceState>(user, path, { signal }),
    refetchInterval: ({ state }) => {
      const session = state.data?.session;
      return session ? Math.max(150, session.codeExpiresInMs + 50) : false;
    },
    retry: false,
  });
  const change = useMutation({
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    mutationFn: async (action: "start" | "stop") => {
      if (action === "start") return academicRequest<QrAttendanceState>(user, path, { method: "POST" });
      await academicRequest<void>(user, path, { method: "DELETE" });
      return { date, session: null } satisfies QrAttendanceState;
    },
    onSuccess: (data) => queryClient.setQueryData(queryKey, data),
    onError: () => { void state.refetch(); },
  });
  const session = state.data?.session;
  const ending = change.isPending && change.variables === "stop";
  return (
    <div className="grid gap-4">
      <LoadState busy={state.isPending} error={state.error} onRetry={() => void state.refetch()} label="QR attendance session" />
      {change.error && <ErrorNotice>{errorMessage(change.error, "Could not update the QR attendance session.")}</ErrorNotice>}
      {!state.error && session && !ending && <RotatingCode key={session.token} session={session} />}
      {state.data && !session && !state.error && <StatusNotice>No QR session is open for this class.</StatusNotice>}
      {state.data && <div>
        <Button disabled={change.isPending || Boolean(state.error)} variant={session ? "outline" : "primary"}
          onClick={() => change.mutate(session ? "stop" : "start")}>
          {change.isPending ? (ending ? "Ending session…" : "Starting session…") : (session ? "End QR session" : "Start QR session")}
        </Button>
      </div>}
    </div>
  );
}

function TeacherQrAttendance({ user }: PortalPageProps) {
  const classId = useId();
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState("");
  const dashboard = useAcademicQuery<AcademicTeacherDashboard>(user, "teacher/dashboard", { page, limit: 20 });
  const data = dashboard.data;
  const selected = data?.classes.items.find(({ id }) => id === selectedId) ?? data?.classes.items[0];
  return (
    <div className="grid gap-5">
      <PageHeading title="QR attendance" description="Open a 10-minute check-in window for one of today’s classes." />
      <section className="academic-card">
        <h2>Today’s classes</h2>
        <LoadState busy={dashboard.isPending} error={dashboard.error} onRetry={() => void dashboard.refetch()} label="your classes" />
        {data && !dashboard.error && (selected ? (
          <>
            <p className="text-sm text-muted-foreground">{formatDate(data.today)}</p>
            <div className="academic-filter">
              <label htmlFor={classId}>Class</label>
              <select className="academic-input" id={classId} value={selected.id} onChange={(event) => setSelectedId(event.target.value)}>
                {data.classes.items.map((slot) => (
                  <option key={slot.id} value={slot.id}>
                    {slot.startTime} · {slot.subjectCode} · {slot.subjectName} · {slot.batchName}
                  </option>
                ))}
              </select>
            </div>
            <TeacherWindow key={data.today + selected.id} user={user} date={data.today} slotId={selected.id} />
            <Pagination result={data.classes} onPage={setPage} label="classes" />
          </>
        ) : (
          <>
            <StatusNotice>You have no scheduled classes on this page.</StatusNotice>
            <Pagination result={data.classes} onPage={setPage} label="classes" />
          </>
        ))}
      </section>
    </div>
  );
}

function StudentQrAttendance({ user }: PortalPageProps) {
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string>();
  const queryClient = useQueryClient();
  const scan = useMutation({
    mutationFn: (token: string) => academicRequest<QrAttendanceReceipt>(user, endpoint + "/scans", { method: "POST", body: { token } }),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["portal", user.id] }); },
  });
  const { mutate } = scan;
  const onDecode = useCallback((token: string) => {
    setScanning(false);
    mutate(token);
  }, [mutate]);
  const onCameraError = useCallback((message: string) => {
    setScanning(false);
    setCameraError(message);
  }, []);

  function openCamera() {
    setCameraError(undefined);
    scan.reset();
    setScanning(true);
  }

  const PreviewIcon = cameraError ? CameraOff : scan.data ? CheckCheck : QrCode;
  return (
    <div className="academic-page">
      <PageHeading title="QR attendance" description="Scan the current attendance code on your teacher’s screen." />
      <section className="academic-card student-qr-card">
        <h2 className="student-learning-heading"><span className="portal-icon-tile"><ScanLine aria-hidden="true" /></span>Attendance scanner</h2>
        <div className="student-qr-screen" data-error={Boolean(cameraError || scan.error)} data-success={Boolean(scan.data)}>
          {scanning ? (
            <Suspense fallback={<StatusNotice loading>Loading the scanner…</StatusNotice>}>
              <CameraScanner onDecode={onDecode} onError={onCameraError} />
            </Suspense>
          ) : <div className="student-qr-message">
            <span className="student-qr-symbol" aria-hidden="true"><PreviewIcon /></span>
            {!scan.isPending && !scan.data && !scan.error && !cameraError && <p role="status">Camera is off.</p>}
            {cameraError && <p role="alert">{cameraError}</p>}
            {scan.error && <p role="alert">{errorMessage(scan.error, "Could not save your attendance. Try scanning again.")}</p>}
            {scan.isPending && <StatusNotice loading>Saving your attendance…</StatusNotice>}
            {scan.data && <p role="status">Marked present for {scan.data.subjectName} on {formatDate(scan.data.date)}.</p>}
          </div>}
          <div className="student-qr-guides" aria-hidden="true"><i /><i /><i /><i /></div>
        </div>
        <div>
          {scanning
            ? <Button variant="outline" onClick={() => setScanning(false)}><Square aria-hidden="true" className="size-4" />Stop camera</Button>
            : <Button disabled={scan.isPending} onClick={openCamera}><Camera aria-hidden="true" className="size-4" />{scan.data || scan.error || cameraError ? "Scan again" : "Open camera"}</Button>}
        </div>
      </section>
    </div>
  );
}

function QrAttendance(props: PortalPageProps) {
  return props.user.role === "teacher" ? <TeacherQrAttendance {...props} /> : <StudentQrAttendance {...props} />;
}

export const qrAttendancePage: PortalPage = {
  path: "qr-attendance",
  label: "QR attendance",
  icon: QrCode,
  Component: QrAttendance,
  roles: ["student", "teacher"],
  module: "qr",
};
