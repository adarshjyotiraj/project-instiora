import {
  academicDateSchema, ATTENDANCE_THRESHOLD, isBelowAttendanceThreshold, objectIdSchema,
  type AcademicAttendanceCounts, type AcademicDaySlot, type AcademicMark, type AcademicPage, type AcademicSlot,
  type AcademicStudentAttendance, type AcademicStudentDashboard, type AcademicStudentDay, type AcademicSubjectAttendance,
  type CampusPublication,
} from "@instiora/shared";
import type { ColumnDef } from "@tanstack/react-table";
import {
  ArrowRight, BellRing, BookOpen, CalendarDays, CalendarCheck, ChartColumn, Check, ChevronRight,
  CircleAlert, ClipboardCheck, ClipboardList, House, MapPin, Receipt, UserRound, X,
} from "lucide-react";
import { useState, type CSSProperties } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  formatDate, LoadState, PageHeading, Pagination, TermFilter, useAcademicQuery, useTermPage,
} from "./academic-ui";
import { Button, EmptyState, InputField, linkClass, Metric, StatusChip } from "./controls";
import { CampusCalendarPage, CampusNoticesPage, CampusSyllabusPage, StudentLeavePage, useCommunicationQuery } from "./communication-pages";
import { DashboardArt } from "./dashboard-art";
import { StudentFeesPage } from "./fee-ui";
import { ProgressBar } from "./primitives";
import { DataTable } from "./table";
import type { PortalPage, PortalPageProps } from "./workspace";

const percentFormat = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const shortWeekday = { weekday: "short" } as const;
const weekdayNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const statusLabels = { Present: "Present", Absent: "Absent", NotMarked: "Not marked", NoLecture: "No lecture" } as const;

function percentageText(value: number | null) {
  return value === null ? "—" : percentFormat.format(Math.floor(value * 10) / 1000);
}

function AttendanceCounts({ counts }: { counts: AcademicAttendanceCounts }) {
  return (
    <dl className="student-counts">
      <div><dt><Check aria-hidden="true" />Attended</dt><dd>{counts.attended}</dd></div>
      <div><dt><X aria-hidden="true" />Missed</dt><dd>{counts.missed}</dd></div>
      <div><dt><BookOpen aria-hidden="true" />Total</dt><dd>{counts.total}</dd></div>
    </dl>
  );
}

function AttendanceProgress({ percentage, label }: { percentage: number | null; label: string }) {
  return (
    <ProgressBar
      tone={isBelowAttendanceThreshold(percentage) ? "low" : "primary"}
      value={percentage ?? 0}
      max={100}
      label={label}
      aria-valuetext={percentage === null ? "No recorded attendance" : percentageText(percentage)}
    />
  );
}

function AttendanceRing({ percentage }: { percentage: number | null }) {
  return (
    <div className="attendance-ring" data-low={isBelowAttendanceThreshold(percentage)} data-empty={percentage === null}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle className="attendance-ring-track" cx="60" cy="60" r="54" />
        <circle cx="60" cy="60" r="54" pathLength="100" strokeDasharray={`${percentage ?? 0} 100`} />
      </svg>
      <div>
        <strong>{percentageText(percentage)}</strong>
        <span>{percentage === null ? "No records" : "Regular"}</span>
      </div>
    </div>
  );
}

function SubjectAttendance({ subject, showExtra = false }: { subject: AcademicSubjectAttendance; showExtra?: boolean }) {
  return (
    <li className="student-subject">
      <div className="attendance-subject-heading">
        <div className="min-w-0">
          <p className="break-words font-semibold">{subject.subjectName}</p>
          <p className="text-xs text-muted-foreground">{subject.subjectCode}</p>
        </div>
        <p className="attendance-percent" data-low={isBelowAttendanceThreshold(subject.percentage)} data-empty={subject.percentage === null}>
          {percentageText(subject.percentage)}
        </p>
      </div>
      <AttendanceProgress percentage={subject.percentage} label={`${subject.subjectName} regular attendance`} />
      <p className="text-xs text-muted-foreground">
        {subject.total ? `${subject.attended} of ${subject.total} regular classes attended` : "No regular attendance recorded"}
      </p>
      {showExtra && subject.extra.total > 0 && (
        <p className="text-xs text-muted-foreground">
          Extra lectures {subject.extra.attended} attended · {subject.extra.missed} missed · {percentageText(subject.extra.percentage)}
        </p>
      )}
    </li>
  );
}

function ClassItem({ slot, status }: { slot: AcademicSlot; status?: AcademicDaySlot["status"] }) {
  return (
    <li className="student-class">
      <div className="student-class-time">
        <time dateTime={slot.startTime}>{slot.startTime}</time>
        <span className="student-time-divider">–</span>
        <time dateTime={slot.endTime}>{slot.endTime}</time>
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="break-words font-semibold">{slot.subjectName}</p>
          {slot.extraDate && <span className="academic-tag">Extra lecture</span>}
        </div>
        <div className="student-class-details">
          <span>{slot.subjectCode}</span>
          <span><UserRound aria-hidden="true" />{slot.teacherName}</span>
          {slot.room && <span><MapPin aria-hidden="true" />{slot.room}</span>}
        </div>
        {status && <StatusChip status={statusLabels[status]} />}
      </div>
    </li>
  );
}

function ClassList({ classes, empty }: { classes: readonly AcademicDaySlot[]; empty: string }) {
  return classes.length ? (
    <ul className="student-timeline">
      {classes.map((slot) => <ClassItem slot={slot} status={slot.status} key={slot.id} />)}
    </ul>
  ) : <EmptyState icon={CalendarDays}>{empty}</EmptyState>;
}

function DashboardPage({ user }: PortalPageProps) {
  const dashboard = useAcademicQuery<AcademicStudentDashboard>(user, "student/dashboard");
  const notices = useCommunicationQuery<AcademicPage<CampusPublication>>(user, "notices", { limit: 3 });
  const data = dashboard.data;

  return (
    <div className="academic-page student-academics">
      <header className="student-greeting">
        <div className="min-w-0">
          <p className="portal-eyebrow">Student Portal</p>
          <h1>Welcome, {user.displayName}. <span aria-hidden="true">👋</span></h1>
        </div>
        {data && <span className="student-date-chip"><CalendarDays aria-hidden="true" />
          <time dateTime={data.today}>{formatDate(data.today, { dateStyle: "full" })}</time>
        </span>}
      </header>
      <div className="student-dashboard-banner">
        <div>
          <p className="student-banner-title">Small steps.<br /> Bright possibilities.</p>
          <p className="student-banner-caption">A little consistency goes a long way.</p>
        </div>
        <DashboardArt />
      </div>
      <LoadState busy={dashboard.isPending} error={dashboard.error} onRetry={() => void dashboard.refetch()} label="your dashboard" />
      {data && (
        <>
          <dl className="student-metrics">
            <Metric icon={ClipboardCheck} label="Regular attendance" value={
              <span className="student-attendance-value">
                {percentageText(data.summary.percentage)}
                {data.summary.percentage !== null && (
                  <StatusChip status={isBelowAttendanceThreshold(data.summary.percentage) ? "Needs attention" : "On track"} />
                )}
              </span>
            } detail={<AttendanceProgress percentage={data.summary.percentage} label="Overall regular attendance" />} />
            <Metric icon={BookOpen} label="Your subjects" value={data.subjects.total} />
            <Metric icon={CalendarDays} label="Classes today" value={data.classes.total} />
          </dl>
          <div className="student-dashboard-panels">
            <section className="academic-card" aria-labelledby="dashboard-attendance">
              <div className="academic-card-heading">
                <div><h2 id="dashboard-attendance">Attendance overview</h2><p>{data.term?.name ?? "No current term"}</p></div>
                <span className="portal-icon-tile"><ChartColumn aria-hidden="true" /></span>
              </div>
              <AttendanceCounts counts={data.summary} />
              {data.belowThreshold > 0 && (
                <p className="academic-warning"><CircleAlert size={17} aria-hidden="true" />
                  {data.belowThreshold} {data.belowThreshold === 1 ? "subject" : "subjects"} below {ATTENDANCE_THRESHOLD}% attendance
                </p>
              )}
              {data.subjects.items.length ? (
                <ul className="student-subjects">
                  {data.subjects.items.map((subject) => <SubjectAttendance subject={subject} key={subject.subjectId} />)}
                </ul>
              ) : <EmptyState icon={BookOpen}>No subject attendance is available for this term.</EmptyState>}
              <Link className={`${linkClass} academic-link`} to="/attendance">View attendance <ArrowRight size={16} aria-hidden="true" /></Link>
            </section>
            <section className="academic-card" aria-labelledby="dashboard-classes">
              <div className="academic-card-heading">
                <div><h2 id="dashboard-classes">Today’s classes</h2><p>{formatDate(data.date, { dateStyle: "long" })}</p></div>
                <span className="portal-icon-tile"><CalendarCheck aria-hidden="true" /></span>
              </div>
              <ClassList classes={data.classes.items} empty="No classes are scheduled today." />
              <Link className={`${linkClass} academic-link`} to="/day">View day attendance <ArrowRight size={16} aria-hidden="true" /></Link>
            </section>
          </div>
          <section className="academic-card" aria-labelledby="dashboard-notices">
            <div className="academic-card-heading">
              <h2 id="dashboard-notices">Latest notices</h2>
              <span className="portal-icon-tile"><BellRing aria-hidden="true" /></span>
            </div>
            <LoadState busy={notices.isPending} error={notices.error} onRetry={() => void notices.refetch()} label="campus notices" />
            {notices.data && (notices.data.items.length ? (
              <ul className="student-notices">
                {notices.data.items.map((item) => (
                  <li key={item.id}><Link to={`/notices?publication=${item.id}`}>{item.title}<ChevronRight aria-hidden="true" /></Link></li>
                ))}
              </ul>
            ) : <EmptyState icon={BellRing}>No campus notices have been published.</EmptyState>)}
            <Link className={`${linkClass} academic-link`} to="/notices">View all notices <ArrowRight size={16} aria-hidden="true" /></Link>
          </section>
        </>
      )}
    </div>
  );
}

function AttendancePage({ user }: PortalPageProps) {
  const [search, setSearch] = useSearchParams();
  const selected = objectIdSchema.safeParse(search.get("termId"));
  const termId = selected.success ? selected.data : undefined;
  const parsedPage = Number(search.get("page"));
  const page = Number.isInteger(parsedPage) && parsedPage >= 1 && parsedPage <= 10_000 ? parsedPage : 1;
  const attendance = useAcademicQuery<AcademicStudentAttendance>(user, "student/attendance", { termId, page });
  const data = attendance.data;

  return (
    <div className="academic-page student-academics">
      <PageHeading title="Attendance" description="Review regular classes and extra lectures by term."
        action={<TermFilter user={user} termId={termId} term={termId && data?.term?.id === termId ? data.term : undefined}
          onTerm={(term) => setSearch(term ? { termId: term.id } : {})} />} />
      <LoadState busy={attendance.isPending} error={attendance.error} onRetry={() => void attendance.refetch()} label="attendance" />
      {data && (
        <>
          {!data.term && <EmptyState icon={CalendarDays}>There is no current term.</EmptyState>}
          <div className="student-attendance-panels">
            <section className="academic-card" aria-labelledby="attendance-regular-heading">
              <div className="academic-card-heading">
                <div><h2 id="attendance-regular-heading">Regular attendance</h2>{data.term && <p>{data.term.name}</p>}</div>
                <span className="portal-icon-tile"><ChartColumn aria-hidden="true" /></span>
              </div>
              <div className="student-summary">
                <AttendanceRing percentage={data.summary.percentage} />
                <AttendanceCounts counts={data.summary} />
              </div>
              {isBelowAttendanceThreshold(data.summary.percentage) && (
                <p className="academic-warning"><CircleAlert size={17} aria-hidden="true" />Regular attendance is below {ATTENDANCE_THRESHOLD}%.</p>
              )}
            </section>
            <section className="academic-card" aria-labelledby="attendance-extra-heading">
              <div className="academic-card-heading">
                <h2 id="attendance-extra-heading">Extra lecture attendance</h2>
                <span className="portal-icon-tile"><BookOpen aria-hidden="true" /></span>
              </div>
              <div className="attendance-headline"><strong>{percentageText(data.summary.extra.percentage)}</strong></div>
              <AttendanceCounts counts={data.summary.extra} />
              {!data.summary.extra.total && <EmptyState icon={BookOpen}>No extra lecture attendance recorded.</EmptyState>}
            </section>
          </div>
          <section className="academic-card" aria-labelledby="attendance-subjects-heading">
            <div className="academic-card-heading">
              <div><h2 id="attendance-subjects-heading">Subject attendance</h2><p>Lowest regular attendance first</p></div>
              {data.belowThreshold > 0 && <StatusChip status="Absent">{data.belowThreshold} below {ATTENDANCE_THRESHOLD}%</StatusChip>}
            </div>
            {data.subjects.items.length ? (
              <ul className="student-subjects student-subject-grid">
                {data.subjects.items.map((subject) => <SubjectAttendance subject={subject} key={subject.subjectId} showExtra />)}
              </ul>
            ) : <EmptyState icon={BookOpen}>No subject attendance is available for this term.</EmptyState>}
            <Pagination result={data.subjects} onPage={(next) =>
              setSearch({ ...(termId ? { termId } : {}), page: String(next) })} label="subjects" />
          </section>
        </>
      )}
    </div>
  );
}

function shiftDate(date: string, days: number) {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

function DateStrip({ date, onDate }: { date: string; onDate: (date: string) => void }) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
  const monday = shiftDate(date, 1 - weekday);
  const dates = Array.from({ length: 7 }, (_, index) => shiftDate(monday, index));
  return (
    <div className="academic-date-strip" aria-label="Dates this week" role="group">
      {dates.map((item) => (
        <Button key={item} variant={item === date ? "primary" : "outline"} aria-pressed={item === date}
          aria-label={formatDate(item, { dateStyle: "full" })} disabled={!academicDateSchema.safeParse(item).success}
          onClick={() => onDate(item)}>
          <span>{formatDate(item, shortWeekday)}</span><strong>{Number(item.slice(-2))}</strong>
        </Button>
      ))}
    </div>
  );
}

function DayPage({ user }: PortalPageProps) {
  const [date, setDate] = useState<string>();
  const [page, setPage] = useState(1);
  const day = useAcademicQuery<AcademicStudentDay>(user, "student/day", { date, page });
  const selected = date ?? day.data?.date;

  function selectDate(value: string) {
    if (value && !academicDateSchema.safeParse(value).success) return;
    setDate(value || undefined);
    setPage(1);
  }

  return (
    <div className="academic-page student-academics">
      <PageHeading title="Day attendance" description="Check the status of each scheduled class." />
      <section className="academic-card student-day" aria-labelledby="day-schedule-heading">
        <div className="academic-card-heading">
          <div><h2 id="day-schedule-heading">Daily schedule</h2>{selected && <p>{formatDate(selected, { dateStyle: "full" })}</p>}</div>
          <span className="portal-icon-tile"><CalendarDays aria-hidden="true" /></span>
        </div>
        <div className="academic-date-controls">
          <InputField label="Choose date" type="date" min="1900-01-01" max="2200-12-31" value={selected ?? ""}
            onChange={(event) => selectDate(event.target.value)} />
          <Button variant="outline" onClick={() => {
            if (!date && page === 1) void day.refetch();
            else selectDate("");
          }}>Today</Button>
        </div>
        {selected && <DateStrip date={selected} onDate={selectDate} />}
        <LoadState busy={day.isPending} error={day.error} onRetry={() => void day.refetch()} label="day attendance" />
        {day.data && (
          <>
            <ClassList classes={day.data.classes.items} empty="No classes are scheduled for this date." />
            <Pagination result={day.data.classes} onPage={setPage} label="classes" />
          </>
        )}
      </section>
    </div>
  );
}

function TimetablePage({ user }: PortalPageProps) {
  const { term, selectTerm, page, setPage } = useTermPage();
  const current = useAcademicQuery<AcademicStudentDashboard>(user, "student/dashboard", {}, !term);
  const selectedTerm = term ?? current.data?.term;
  const timetable = useAcademicQuery<AcademicPage<AcademicSlot>>(user, "slots", { termId: selectedTerm?.id, page }, Boolean(selectedTerm));
  const slots = timetable.data?.items ?? [];
  const extra = slots.filter((slot): slot is AcademicSlot & { extraDate: string } => Boolean(slot.extraDate));
  const days = weekdayNames.map((name, index) => ({
    name,
    weekday: index + 1,
    classes: slots.filter((slot) => slot.weekday === index + 1 && !slot.extraDate),
  })).filter((day) => day.classes.length);
  const startTimes = [...new Set(days.flatMap(({ classes }) => classes.map((slot) => slot.startTime)))].sort();
  const today = selectedTerm?.id === current.data?.term?.id ? current.data?.today : undefined;
  const weekdayToday = today ? new Date(`${today}T00:00:00Z`).getUTCDay() || 7 : undefined;

  return (
    <div className="academic-page student-academics">
      <PageHeading title="Timetable" description={selectedTerm?.name} action={<TermFilter user={user} term={term} onTerm={selectTerm} />} />
      {!term && <LoadState busy={current.isPending} error={current.error} onRetry={() => void current.refetch()} label="the current term" />}
      {current.data && !selectedTerm && <EmptyState icon={CalendarDays}>There is no current term.</EmptyState>}
      {selectedTerm && <LoadState busy={timetable.isPending} error={timetable.error} onRetry={() => void timetable.refetch()} label="your timetable" />}
      {timetable.data && (
        <>
          {!slots.length && <EmptyState icon={CalendarDays}>No classes are scheduled for this term.</EmptyState>}
          {days.length > 0 && (
            <div className="portal-card student-week" role="region" aria-label="Weekly timetable" tabIndex={0}
              style={{ "--schedule-times": startTimes.length } as CSSProperties}>
              {days.map(({ name, weekday, classes }) => (
                <section className="student-week-day" key={name} aria-label={name} data-today={weekday === weekdayToday}>
                  <h2>{name}{weekday === weekdayToday && <span className="student-today">Today</span>}</h2>
                  {startTimes.map((time) => {
                    const matches = classes.filter((slot) => slot.startTime === time);
                    return matches.length ? (
                      <ul key={time} className="student-slot-list">
                        {matches.map((slot) => <ClassItem key={slot.id} slot={slot} />)}
                      </ul>
                    ) : <div key={time} className="student-free-slot" aria-hidden="true" />;
                  })}
                </section>
              ))}
            </div>
          )}
          {extra.length > 0 && (
            <section className="academic-card" aria-labelledby="timetable-extra-heading">
              <h2 id="timetable-extra-heading">Extra lectures</h2>
              <ul className="grid gap-3">
                {extra.map((slot) => (
                  <li key={slot.id}>
                    <p className="mb-1 text-sm font-medium">{formatDate(slot.extraDate, { dateStyle: "full" })}</p>
                    <ul className="student-slot-list"><ClassItem slot={slot} /></ul>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <Pagination result={timetable.data} onPage={setPage} label="classes" />
        </>
      )}
    </div>
  );
}

const markColumns: ColumnDef<AcademicMark>[] = [
  { accessorKey: "title", header: "Assessment" },
  { accessorKey: "subjectName", header: "Subject", cell: ({ row: { original } }) => <>{original.subjectName}<span>{original.subjectCode}</span></> },
  { accessorKey: "assessedOn", header: "Date", cell: ({ row }) => formatDate(row.original.assessedOn) },
  { accessorKey: "score", header: "Marks", cell: ({ row: { original } }) => <>{original.score} / {original.maxScore}</> },
];

function MarksPage({ user }: PortalPageProps) {
  const { term, selectTerm, page, setPage } = useTermPage();
  const marks = useAcademicQuery<AcademicPage<AcademicMark>>(user, "student/marks", { termId: term?.id, page });
  return (
    <div className="academic-page student-academics">
      <PageHeading title="Marks" description="Review your marks by term." action={<TermFilter user={user} term={term} onTerm={selectTerm} />} />
      <LoadState busy={marks.isPending} error={marks.error} onRetry={() => void marks.refetch()} label="marks" />
      {marks.data && (
        <section className="academic-card" aria-labelledby="marks-heading">
          <h2 id="marks-heading">Assessment marks</h2>
          <DataTable items={marks.data.items} columns={markColumns} label="Assessment marks" rowHeaderColumn="title"
            getRowId={(mark) => mark.id} empty="No marks have been published for this term." />
          <Pagination result={marks.data} onPage={setPage} label="marks" />
        </section>
      )}
    </div>
  );
}

export const studentPages: readonly PortalPage[] = [
  { path: "", label: "Dashboard", icon: House, Component: DashboardPage },
  { path: "attendance", label: "Attendance", icon: ChartColumn, Component: AttendancePage },
  { path: "day", label: "Day attendance", icon: CalendarCheck, Component: DayPage },
  { path: "timetable", label: "Timetable", icon: CalendarDays, Component: TimetablePage },
  { path: "marks", label: "Marks", icon: ClipboardList, Component: MarksPage },
  { path: "fees", label: "Fees", icon: Receipt, Component: StudentFeesPage },
  { path: "notices", label: "Notices", icon: BellRing, Component: CampusNoticesPage },
  { path: "calendar", label: "Calendar", icon: CalendarDays, Component: CampusCalendarPage },
  { path: "leave", label: "Leave", icon: CalendarCheck, Component: StudentLeavePage },
  { path: "syllabus", label: "Syllabus", icon: BookOpen, Component: CampusSyllabusPage },
];
