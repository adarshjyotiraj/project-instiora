import {
  academicDateSchema, ATTENDANCE_THRESHOLD, isBelowAttendanceThreshold, objectIdSchema,
  type AcademicAttendanceCounts, type AcademicDaySlot, type AcademicMark, type AcademicPage, type AcademicSlot,
  type AcademicStudentAttendance, type AcademicStudentDashboard, type AcademicStudentDay, type AcademicSubjectAttendance,
  type CampusPublication,
} from "@instiora/shared";
import {
  ArrowRight, BellRing, BookOpen, CalendarDays, CalendarCheck, ChartColumn, CircleAlert, ClipboardList, Clock3, House, MapPin, Receipt, UserRound,
} from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  formatDate, LoadState, PageHeading, Pagination, TermFilter, useAcademicQuery, useTermPage,
} from "./academic-ui";
import { Button, InputField, linkClass } from "./controls";
import { CampusCalendarPage, CampusNoticesPage, CampusSyllabusPage, StudentLeavePage, useCommunicationQuery } from "./communication-pages";
import { StudentFeesPage } from "./fee-ui";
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
    <dl className="attendance-counts">
      <div><dt>Attended</dt><dd>{counts.attended}</dd></div>
      <div><dt>Missed</dt><dd>{counts.missed}</dd></div>
      <div><dt>Total</dt><dd>{counts.total}</dd></div>
    </dl>
  );
}

function AttendanceProgress({ percentage, label }: { percentage: number | null; label: string }) {
  return (
    <progress
      className="attendance-progress"
      data-low={isBelowAttendanceThreshold(percentage)}
      value={percentage ?? 0}
      max={100}
      aria-label={label}
      aria-valuetext={percentage === null ? "No recorded attendance" : percentageText(percentage)}
    />
  );
}

function AttendanceRing({ percentage }: { percentage: number | null }) {
  return (
    <div className="attendance-ring" data-low={isBelowAttendanceThreshold(percentage)}>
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
    <li className="attendance-subject">
      <div className="attendance-subject-heading">
        <div className="min-w-0">
          <p className="break-words font-semibold">{subject.subjectName}</p>
          <p className="text-xs text-muted-foreground">{subject.subjectCode}</p>
        </div>
        <p className="attendance-percent" data-low={isBelowAttendanceThreshold(subject.percentage)}>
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
    <li className="academic-class">
      <div className="academic-class-time">
        <Clock3 size={14} aria-hidden="true" />
        <span>{slot.startTime}–{slot.endTime}</span>
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="break-words font-semibold">{slot.subjectName}</p>
          {slot.extraDate && <span className="academic-tag">Extra lecture</span>}
        </div>
        <div className="academic-class-details">
          <span>{slot.subjectCode}</span>
          <span><UserRound size={14} aria-hidden="true" />{slot.teacherName}</span>
          {slot.room && <span><MapPin size={14} aria-hidden="true" />{slot.room}</span>}
        </div>
      </div>
      {status && <span className="academic-tag" data-status={status}>{statusLabels[status]}</span>}
    </li>
  );
}

function ClassList({ classes, empty }: { classes: readonly AcademicDaySlot[]; empty: string }) {
  return classes.length ? (
    <ul className="academic-classes">
      {classes.map((slot) => <ClassItem slot={slot} status={slot.status} key={slot.id} />)}
    </ul>
  ) : <p className="academic-empty">{empty}</p>;
}

function DashboardPage({ user }: PortalPageProps) {
  const dashboard = useAcademicQuery<AcademicStudentDashboard>(user, "student/dashboard");
  const notices = useCommunicationQuery<AcademicPage<CampusPublication>>(user, "notices", { limit: 3 });
  const data = dashboard.data;

  return (
    <div className="academic-page">
      <header className="student-hero">
        <div className="min-w-0">
          <h1>Student Portal</h1>
          <p className="break-words">Welcome, {user.displayName}.</p>
        </div>
        {data && <span><CalendarDays size={18} aria-hidden="true" />{formatDate(data.today, { dateStyle: "full" })}</span>}
      </header>
      <LoadState busy={dashboard.isPending} error={dashboard.error} onRetry={() => void dashboard.refetch()} label="your dashboard" />
      {data && (
        <>
          <div className="academic-grid">
            <section className="academic-card" aria-labelledby="dashboard-attendance">
              <div className="academic-card-heading">
                <div><h2 id="dashboard-attendance">Attendance overview</h2><p>{data.term?.name ?? "No current term"}</p></div>
                <span className="academic-section-icon"><ChartColumn size={21} aria-hidden="true" /></span>
              </div>
              <div className="attendance-headline">
                <strong>{percentageText(data.summary.percentage)}</strong><span>Regular attendance</span>
              </div>
              <AttendanceProgress percentage={data.summary.percentage} label="Overall regular attendance" />
              <AttendanceCounts counts={data.summary} />
              {data.belowThreshold > 0 && (
                <p className="academic-warning"><CircleAlert size={17} aria-hidden="true" />
                  {data.belowThreshold} {data.belowThreshold === 1 ? "subject" : "subjects"} below {ATTENDANCE_THRESHOLD}% attendance
                </p>
              )}
              {data.subjects.items.length > 0 && (
                <ul className="attendance-subjects">
                  {data.subjects.items.map((subject) => <SubjectAttendance subject={subject} key={subject.subjectId} />)}
                </ul>
              )}
              <Link className={`${linkClass} academic-link`} to="/attendance">View attendance <ArrowRight size={16} aria-hidden="true" /></Link>
            </section>
            <section className="academic-card" aria-labelledby="dashboard-classes">
              <div className="academic-card-heading">
                <div><h2 id="dashboard-classes">Today’s classes</h2><p>{formatDate(data.date, { dateStyle: "long" })}</p></div>
                <span className="academic-section-icon"><CalendarCheck size={21} aria-hidden="true" /></span>
              </div>
              <ClassList classes={data.classes.items} empty="No classes are scheduled today." />
              <Link className={`${linkClass} academic-link`} to="/day">View day attendance <ArrowRight size={16} aria-hidden="true" /></Link>
            </section>
          </div>
          <section className="academic-card" aria-labelledby="dashboard-notices">
            <h2 id="dashboard-notices">Latest notices</h2>
            <LoadState busy={notices.isPending} error={notices.error} onRetry={() => void notices.refetch()} label="campus notices" />
            {notices.data && (notices.data.items.length ? (
              <ul className="grid gap-2">
                {notices.data.items.map((item) => (
                  <li key={item.id}><Link className="font-semibold text-primary underline" to={`/notices?publication=${item.id}`}>{item.title}</Link></li>
                ))}
              </ul>
            ) : <p className="academic-empty">No campus notices have been published.</p>)}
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
    <div className="academic-page">
      <PageHeading title="Attendance" description="Review regular classes and extra lectures by term."
        action={<TermFilter user={user} termId={termId} term={termId && data?.term?.id === termId ? data.term : undefined}
          onTerm={(term) => setSearch(term ? { termId: term.id } : {})} />} />
      <LoadState busy={attendance.isPending} error={attendance.error} onRetry={() => void attendance.refetch()} label="attendance" />
      {data && (
        <>
          {!data.term && <p className="academic-empty">There is no current term.</p>}
          <div className="academic-grid">
            <section className="academic-card" aria-labelledby="attendance-regular-heading">
              <div className="academic-card-heading">
                <div><h2 id="attendance-regular-heading">Regular attendance</h2>{data.term && <p>{data.term.name}</p>}</div>
                <span className="academic-section-icon"><ChartColumn size={21} aria-hidden="true" /></span>
              </div>
              <div className="attendance-summary">
                <AttendanceRing percentage={data.summary.percentage} />
                <AttendanceCounts counts={data.summary} />
              </div>
              {isBelowAttendanceThreshold(data.summary.percentage) && (
                <p className="academic-warning"><CircleAlert size={17} aria-hidden="true" />Regular attendance is below {ATTENDANCE_THRESHOLD}%.</p>
              )}
            </section>
            <section className="academic-card" aria-labelledby="attendance-extra-heading">
              <h2 id="attendance-extra-heading">Extra lecture attendance</h2>
              <div className="attendance-headline"><strong>{percentageText(data.summary.extra.percentage)}</strong></div>
              <AttendanceCounts counts={data.summary.extra} />
              {!data.summary.extra.total && <p className="text-sm text-muted-foreground">No extra lecture attendance recorded.</p>}
            </section>
          </div>
          <section className="academic-card" aria-labelledby="attendance-subjects-heading">
            <div className="academic-card-heading">
              <div><h2 id="attendance-subjects-heading">Subject attendance</h2><p>Lowest regular attendance first</p></div>
              {data.belowThreshold > 0 && <span className="academic-tag" data-status="Absent">{data.belowThreshold} below {ATTENDANCE_THRESHOLD}%</span>}
            </div>
            {data.subjects.items.length ? (
              <ul className="attendance-subjects">
                {data.subjects.items.map((subject) => <SubjectAttendance subject={subject} key={subject.subjectId} showExtra />)}
              </ul>
            ) : <p className="academic-empty">No subject attendance is available for this term.</p>}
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
    <div className="academic-page">
      <PageHeading title="Day attendance" description="Check the status of each scheduled class." />
      <section className="academic-card" aria-labelledby="day-schedule-heading">
        <div className="academic-card-heading">
          <div><h2 id="day-schedule-heading">Daily schedule</h2>{selected && <p>{formatDate(selected, { dateStyle: "full" })}</p>}</div>
          <span className="academic-section-icon"><CalendarDays size={21} aria-hidden="true" /></span>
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

  return (
    <div className="academic-page">
      <PageHeading title="Timetable" description={selectedTerm?.name} action={<TermFilter user={user} term={term} onTerm={selectTerm} />} />
      {!term && <LoadState busy={current.isPending} error={current.error} onRetry={() => void current.refetch()} label="the current term" />}
      {current.data && !selectedTerm && <p className="academic-empty">There is no current term.</p>}
      {selectedTerm && <LoadState busy={timetable.isPending} error={timetable.error} onRetry={() => void timetable.refetch()} label="your timetable" />}
      {timetable.data && (
        <>
          {!slots.length && <p className="academic-empty">No classes are scheduled for this term.</p>}
          {weekdayNames.map((name, index) => {
            const classes = slots.filter(({ weekday, extraDate }) => weekday === index + 1 && !extraDate);
            return classes.length ? (
              <section className="academic-card" key={name} aria-label={name}>
                <h2>{name}</h2>
                <ul className="academic-classes">{classes.map((slot) => <ClassItem key={slot.id} slot={slot} />)}</ul>
              </section>
            ) : null;
          })}
          {extra.length > 0 && (
            <section className="academic-card" aria-labelledby="timetable-extra-heading">
              <h2 id="timetable-extra-heading">Extra lectures</h2>
              <ul className="grid gap-3">
                {extra.map((slot) => (
                  <li key={slot.id}>
                    <p className="mb-1 text-sm font-medium">{formatDate(slot.extraDate, { dateStyle: "full" })}</p>
                    <ul className="academic-classes"><ClassItem slot={slot} /></ul>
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

function MarksPage({ user }: PortalPageProps) {
  const { term, selectTerm, page, setPage } = useTermPage();
  const marks = useAcademicQuery<AcademicPage<AcademicMark>>(user, "student/marks", { termId: term?.id, page });
  return (
    <div className="academic-page">
      <PageHeading title="Marks" description="Review your marks by term." action={<TermFilter user={user} term={term} onTerm={selectTerm} />} />
      <LoadState busy={marks.isPending} error={marks.error} onRetry={() => void marks.refetch()} label="marks" />
      {marks.data && (
        <section className="academic-card" aria-labelledby="marks-heading">
          <h2 id="marks-heading">Assessment marks</h2>
          {marks.data.items.length ? (
            <div className="academic-table-scroll" tabIndex={0} role="region" aria-labelledby="marks-heading">
              <table className="academic-table">
                <thead><tr><th scope="col">Assessment</th><th scope="col">Subject</th><th scope="col">Date</th><th scope="col">Marks</th></tr></thead>
                <tbody>
                  {marks.data.items.map((mark) => (
                    <tr key={mark.id}>
                      <th scope="row">{mark.title}</th>
                      <td>{mark.subjectName}<span>{mark.subjectCode}</span></td>
                      <td>{formatDate(mark.assessedOn)}</td>
                      <td>{mark.score} / {mark.maxScore}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="academic-empty">No marks have been published for this term.</p>}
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
