import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Link, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, Bell, BookOpen, CalendarDays, Check, CheckCheck, ChevronDown, ChevronRight, CircleAlert, ClipboardCheck, Clock3, ExternalLink, FileText, GraduationCap, LayoutDashboard, LogOut, Mail, MapPin, Menu, Phone, Search, Settings, ShieldCheck, Sparkles, UserRound, UsersRound, X } from 'lucide-react';
import { api, getToken, setToken } from './api.js';
import { marksPercentage } from '../../shared/marks.mjs';

const Auth = createContext(null);
const AcademicDay = createContext('');
const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const formatDate = (value, options = {}) => value ? new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata', ...options }).format(new Date(value)) : 'Not provided';
const academicDate = () => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date());
const percentage = (n) => `${Number(n || 0).toFixed(1).replace(/\.0$/, '')}%`;
const belowAttendanceTarget = ({ present = 0, total = 0 }) => total > 0 && present * 100 < total * 75;
const initials = (name = '') => name.split(' ').map((s) => s[0]).slice(0, 2).join('').toUpperCase();
const safeLink = (url) => /^https?:\/\//i.test(url || '') ? url : undefined;

function useAcademicDay() {
  const [day, setDay] = useState(academicDate);
  useEffect(() => {
    const update = () => setDay(academicDate());
    const nextMidnight = Date.parse(`${day}T00:00:00+05:30`) + 86400000;
    const timer = setTimeout(update, Math.max(1, nextMidnight - Date.now() + 50));
    window.addEventListener('focus', update);
    return () => { clearTimeout(timer); window.removeEventListener('focus', update); };
  }, [day]);
  return day;
}

function useResource(path, refreshKey) {
  const [state, setState] = useState({ loading: true, data: null, error: '' });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setState({ loading: true, data: null, error: '' });
    api(path).then((data) => { if (active) setState({ loading: false, data, error: '' }); }).catch((error) => { if (active) setState({ loading: false, data: null, error: error.message }); });
    return () => { active = false; };
  }, [path, revision, refreshKey]);
  return { ...state, retry: () => setRevision((v) => v + 1) };
}

function Loading({ label = 'Getting everything ready…' }) {
  return <div className="loading-state" role="status"><div className="spinner" /><span>{label}</span></div>;
}
function Empty({ title = 'Nothing here yet', text = 'New information will appear here when your college adds it.', icon: Icon = BookOpen }) {
  return <div className="empty-state"><div className="empty-icon"><Icon size={25} /></div><h3>{title}</h3><p>{text}</p></div>;
}
function Resource({ resource, children }) {
  if (resource.loading) return <Loading />;
  if (resource.error) return <div className="error-state" role="alert"><CircleAlert size={26} /><h3>We couldn’t load this page</h3><p>{resource.error}</p><button className="button primary" onClick={resource.retry}>Try again</button></div>;
  return children(resource.data);
}
function PageTitle({ eyebrow = 'YOUR STUDENT WORKSPACE', title, description, children }) {
  return <div className="page-heading"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1>{description && <p>{description}</p>}</div>{children && <div className="heading-actions">{children}</div>}</div>;
}
function Status({ value = 'NotMarked' }) {
  const label = { NotMarked: 'Not marked', NoLecture: 'No lecture' }[value] || value;
  return <span className={`status status-${String(value).toLowerCase()}`}><span />{label}</span>;
}
function Progress({ value, warning = false, className = '' }) {
  return <div className={`progress ${warning ? 'warning' : ''} ${className}`} role="progressbar" aria-valuenow={Number(value || 0)} aria-valuemin={0} aria-valuemax={100} aria-label="Attendance percentage"><span style={{ width: `${Math.min(100, Math.max(0, Number(value || 0)))}%` }} /></div>;
}
function CardHeading({ icon: Icon, title, text, to, action = 'View all' }) {
  return <div className="card-heading"><div>{Icon && <span className="title-icon"><Icon size={18} /></span>}<div><h2>{title}</h2>{text && <p>{text}</p>}</div></div>{to && <Link className="text-link" to={to}>{action}<ArrowUpRight size={15} /></Link>}</div>;
}

function Login() {
  const { student, login } = useContext(Auth);
  const [admissionNo, setAdmissionNo] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();
  if (student) return <Navigate to="/dashboard" replace />;
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('');
    try { await login(admissionNo, password); navigate('/dashboard', { replace: true }); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return <div className="login-page"><div className="login-story"><Link className="brand brand-light" to="/login"><span className="brand-mark"><GraduationCap size={27} /></span><span>instiora<span className="brand-dot">.</span></span></Link><div className="login-story-content"><span className="light-pill"><Sparkles size={15} /> A little clarity. A lot of possibility.</span><h1>Your college life,<br />all in one place.</h1><p>Keep up with your classes, celebrate your progress, and make room for what’s next.</p><div className="login-illustration" aria-hidden="true"><div className="illustration-orbit orbit-one" /><div className="illustration-orbit orbit-two" /><div className="illustration-book"><BookOpen size={94} strokeWidth={1.3} /></div><div className="illustration-mini mini-one"><CheckCheck size={20} /><span>Stay on track</span></div><div className="illustration-mini mini-two"><CalendarDays size={20} /><span>Find your rhythm</span></div><span className="illustration-spark spark-one">✦</span><span className="illustration-spark spark-two">✧</span></div></div><p className="login-story-footer">Built for the way you learn.</p></div><main className="login-main"><div className="login-form-wrap"><div className="login-welcome-icon"><GraduationCap size={28} /></div><div className="eyebrow">STUDENT PORTAL</div><h2>Welcome back.</h2><p className="login-description">A new day to learn something great.<br />Sign in to your student account.</p><form onSubmit={submit}><label htmlFor="admissionNo">Admission number</label><input id="admissionNo" autoComplete="username" placeholder="e.g. S001" value={admissionNo} onChange={(e) => setAdmissionNo(e.target.value)} required autoFocus /><label htmlFor="password">Password</label><input id="password" type="password" autoComplete="current-password" placeholder="Enter your password" value={password} onChange={(e) => setPassword(e.target.value)} required />{error && <div className="form-message error" role="alert">{error}</div>}<button className="button primary login-button" disabled={busy}>{busy ? 'Signing you in…' : <>Sign in to your workspace<ArrowRight size={18} /></>}</button></form><div className="demo-login"><span className="demo-icon"><ShieldCheck size={19} /></span><div><strong>Take a look around</strong><p>Demo account: <button type="button" onClick={() => { setAdmissionNo('S001'); setPassword('demo123'); }}>S001 / demo123</button></p></div></div><div className="login-staff">Teacher or administrator? <a href="http://localhost:8501" target="_blank" rel="noreferrer">Open staff portal <ArrowUpRight size={13} /></a></div></div><div className="login-bottom">Instiora College ERP <span>Fictional data · Demo workspace</span></div></main></div>;
}

const navGroups = [
  { label: 'WORKSPACE', links: [['/dashboard', 'Overview', LayoutDashboard], ['/attendance', 'Attendance', ClipboardCheck], ['/marks', 'Examination & marks', FileText]] },
  { label: 'ACADEMICS', links: [['/timetable', 'Timetable', CalendarDays], ['/syllabus', 'Syllabus', BookOpen], ['/calendar', 'Academic calendar', CalendarDays], ['/circulars', 'Notice board', Bell]] },
  { label: 'PERSONAL', links: [['/profile', 'My profile', UserRound], ['/contact', 'College contact', MapPin], ['/settings', 'Settings', Settings]] },
];
function Layout() {
  const { student, logout } = useContext(Auth);
  const academicDay = useContext(AcademicDay);
  const [menu, setMenu] = useState(false);
  const drawer = useRef(null);
  const menuToggle = useRef(null);
  const location = useLocation();
  useEffect(() => { setMenu(false); }, [location.key]);
  useEffect(() => { window.scrollTo(0, 0); }, [location.pathname]);
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 651px)');
    const closeOnDesktop = () => { if (desktop.matches) setMenu(false); };
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, []);
  useEffect(() => {
    if (!menu) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const controls = drawer.current?.querySelectorAll('a[href], button:not(:disabled)');
    const firstControl = controls?.[0];
    const lastControl = controls?.[controls.length - 1];
    const toggle = menuToggle.current;
    firstControl?.focus({ preventScroll: true });
    function handleDrawerKey(event) {
      if (event.key === 'Escape') setMenu(false);
      if (event.key !== 'Tab' || !firstControl || !lastControl) return;
      const from = event.shiftKey ? firstControl : lastControl;
      const to = event.shiftKey ? lastControl : firstControl;
      if (document.activeElement === from) {
        event.preventDefault();
        to.focus();
      }
    }
    document.addEventListener('keydown', handleDrawerKey);
    return () => {
      document.removeEventListener('keydown', handleDrawerKey);
      document.body.style.overflow = previousOverflow;
      toggle?.focus({ preventScroll: true });
    };
  }, [menu]);
  const currentTitle = navGroups.flatMap((g) => g.links).find(([path]) => path === location.pathname)?.[1] || 'Student workspace';
  return <div className="app-shell">{menu && <button className="sidebar-overlay" aria-hidden="true" tabIndex={-1} onClick={() => setMenu(false)} />}<div ref={drawer} id="student-navigation" className={`sidebar ${menu ? 'is-open' : ''}`} role={menu ? 'dialog' : 'complementary'} aria-modal={menu || undefined} aria-label={menu ? 'Student navigation' : undefined}>{menu && <button type="button" className="icon-button drawer-close" onClick={() => setMenu(false)} aria-label="Close navigation"><X size={22} /></button>}<Link className="brand" to="/dashboard"><span className="brand-mark"><GraduationCap size={26} /></span><span>instiora<span className="brand-dot">.</span></span></Link><div className="workspace-label"><span className="workspace-icon"><GraduationCap size={17} /></span><div><strong>Student portal</strong><span>Your learning companion</span></div><ChevronDown size={15} /></div><nav aria-label="Main navigation">{navGroups.map((group) => <div className="nav-group" key={group.label}><div className="nav-label">{group.label}</div>{group.links.map(([path, label, Icon]) => <NavLink key={path} to={path} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}><Icon size={19} strokeWidth={1.7} /><span>{label}</span>{path === '/dashboard' && <span className="nav-current-dot" />}</NavLink>)}</div>)}</nav><div className="sidebar-bottom"><div className="support-card"><div className="support-icon"><Sparkles size={19} /></div><strong>A little help goes a long way.</strong><p>Your college team is here for you.</p><Link to="/contact">Get in touch <ArrowUpRight size={14} /></Link></div><button className="sidebar-account" onClick={logout} title="Sign out"><span className="avatar small">{initials(student.name)}</span><span><strong>{student.name}</strong><small>{student.admissionNo} · Student</small></span><LogOut size={17} /></button></div></div><div className="main-shell" inert={menu ? '' : undefined}><header className="topbar"><div className="topbar-left"><button ref={menuToggle} className="icon-button mobile-menu" onClick={() => setMenu(!menu)} aria-expanded={menu} aria-controls="student-navigation" aria-label={menu ? 'Close navigation' : 'Open navigation'}>{menu ? <X size={22} /> : <Menu size={22} />}</button><span className="breadcrumb">Workspace<ChevronRight size={14} /><strong>{currentTitle}</strong></span></div><div className="topbar-right"><span className="today-date"><CalendarDays size={15} />{formatDate(`${academicDay}T00:00:00+05:30`, { weekday: 'short', year: 'numeric' })}</span><Link className="icon-button notification-button" to="/circulars" aria-label="Open notice board"><Bell size={20} /><span /></Link><span className="topbar-divider" /><Link className="topbar-profile" to="/profile"><span className="avatar">{initials(student.name)}</span><span><strong>{student.name}</strong><small>{student.batch} · Section {student.section}</small></span><ChevronDown size={14} /></Link></div></header><main className="page-content"><Outlet /></main><footer className="app-footer"><span>© {new Date().getFullYear()} Instiora. A better college day.</span><span><span className="demo-dot" />Fictional demo workspace</span></footer></div></div>;
}

function SubjectBars({ subjects = [], detailed = false }) {
  if (!subjects.length) return <Empty title="No attendance recorded" text="Your subject attendance will appear after your first class is marked." />;
  return <div className={`subject-bars ${detailed ? 'detailed' : ''}`}>{subjects.map((item, i) => <div className="subject-bar-row" key={item.subject?._id || i}><div className="subject-bar-header"><div>{detailed && <span className="subject-number">{String(i + 1).padStart(2, '0')}</span>}<span><strong>{item.subject?.name || 'Subject'}</strong>{detailed && <small>{item.subject?.code} · {item.present} attended of {item.total} classes</small>}</span></div><span className={belowAttendanceTarget(item) ? 'text-danger' : ''}>{percentage(item.percentage)}{detailed && belowAttendanceTarget(item) && <CircleAlert size={15} />}</span></div><Progress value={item.percentage} warning={belowAttendanceTarget(item)} /></div>)}</div>;
}

function Dashboard() {
  const academicDay = useContext(AcademicDay);
  const resource = useResource('/dashboard', academicDay);
  return <Resource resource={resource}>{(data) => {
    const attendance = data.attendance || {};
    const student = data.student || {};
    const subjects = attendance.subjects || [];
    const schedule = data.todaySchedule || [];
    const below = Number(attendance.belowThreshold || 0);
    return <><PageTitle eyebrow="MAKE TODAY A GOOD ONE" title={`Hello, ${student.name?.split(' ')[0] || 'there'} 👋`} description="Here’s a little overview of your academic world."><span className="academic-pill"><span />{student.batch} · Year {student.year}</span></PageTitle><div className="dashboard-hero"><div><span className="hero-eyebrow"><Sparkles size={14} />YOUR NEXT CHAPTER STARTS HERE</span><h2>Small steps.<br />Bright possibilities.</h2><p>Keep showing up. Every class brings you closer<br className="desktop-break" /> to where you want to be.</p><Link className="hero-link" to="/timetable">Explore your week <ArrowRight size={16} /></Link></div><div className="hero-art" aria-hidden="true"><div className="hero-circle outer" /><div className="hero-circle inner" /><div className="hero-notebook"><span className="notebook-label">THE FUTURE<br />IS YOURS.</span><div className="notebook-lines"><i /><i /><i /></div><GraduationCap size={53} strokeWidth={1.4} /></div><div className="hero-star star-one">✦</div><div className="hero-star star-two">✧</div><div className="hero-art-pill"><Check size={14} />One class at a time</div><div className="hero-circle-dot" /></div></div><div className="stats-row"><div className="stat-card"><span className="stat-icon"><ClipboardCheck size={20} /></span><div><span className="stat-label">Overall attendance</span><div className="stat-number">{percentage(attendance.overall)}<span className={`small-badge ${belowAttendanceTarget(attendance) ? 'danger-badge' : ''}`}>{attendance.total === 0 ? 'No records' : belowAttendanceTarget(attendance) ? 'Needs attention' : 'On track'}</span></div><Progress value={attendance.overall} warning={belowAttendanceTarget(attendance)} /></div></div><div className="stat-card"><span className="stat-icon"><BookOpen size={20} /></span><div><span className="stat-label">Your subjects</span><div className="stat-number">{String(subjects.length).padStart(2, '0')}</div><span className="stat-footnote">A world of things to learn</span></div></div><div className="stat-card"><span className="stat-icon"><CalendarDays size={20} /></span><div><span className="stat-label">Classes today</span><div className="stat-number">{String(schedule.length).padStart(2, '0')}</div><span className="stat-footnote">{schedule.length ? `${schedule[0]?.startTime} — ${schedule[schedule.length - 1]?.endTime}` : 'A little room to recharge'}</span></div></div></div><div className="dashboard-grid"><section className="card attendance-card"><CardHeading title="Your attendance" text="A little consistency goes a long way." to="/attendance" /><div className="attendance-card-label"><span>SUBJECT</span><span>ATTENDANCE</span></div><SubjectBars subjects={subjects} />{below > 0 ? <div className="inline-alert"><CircleAlert size={17} /><span>{below} {below === 1 ? 'subject needs' : 'subjects need'} a little more attention. Aim for 75%.</span><Link to="/attendance"><ArrowRight size={16} aria-label="View attendance" /></Link></div> : <div className="inline-positive"><ShieldCheck size={17} /><span>{attendance.total > 0 ? 'Looking good! Keep your attendance above 75%.' : 'Your progress starts with your first recorded class.'}</span></div>}</section><section className="card schedule-card"><CardHeading title="Today’s classes" text={formatDate(new Date(), { weekday: 'long' })} to="/timetable" action="Timetable" />{schedule.length ? <div className="schedule-list">{schedule.map((slot, i) => <div className="schedule-item" key={slot._id || i}><div className="schedule-time"><strong>{slot.startTime}</strong><span>{slot.endTime}</span></div><div className="schedule-line"><span /></div><div className="schedule-info"><strong>{slot.subject?.name}</strong><p>{slot.teacher?.name || 'Teacher to be assigned'}</p><div><span><MapPin size={12} />{slot.room || 'TBA'}</span><Status value={slot.status} /></div></div></div>)}</div> : <Empty title="A clear day ahead" text="There are no classes on your schedule today. Make a little time for yourself." icon={CalendarDays} />}</section><section className="card notices-card"><CardHeading title="Around the campus" text="The latest things to know." to="/circulars" />{data.circulars?.length ? <div className="notice-grid">{data.circulars.slice(0, 3).map((circular) => <Link className="notice-preview" to="/circulars" key={circular._id}><div><span className={`category category-${circular.type}`}>{circular.type}</span><span className="notice-date">{formatDate(circular.date)}</span></div><h3>{circular.title}</h3><p>{circular.body}</p><span className="read-notice">Read notice <ArrowUpRight size={14} /></span></Link>)}</div> : <Empty title="All caught up" text="Campus news and new notices will appear here." icon={Bell} />}</section></div></>;
  }}</Resource>;
}

function Attendance() {
  const resource = useResource('/attendance');
  const [historyFilter, setHistoryFilter] = useState('All');
  return <><PageTitle title="Every class counts." description="Your attendance, a little clearer. Keep building your momentum." /><Resource resource={resource}>{(data) => {
    const subjects = [...(data.subjects || [])].sort((a, b) => a.percentage - b.percentage);
    const below = Number(data.belowThreshold || subjects.filter((s) => belowAttendanceTarget(s)).length);
    const history = (data.history || []).filter((r) => historyFilter === 'All' || r.status === historyFilter);
    return <>{below > 0 && <div className="warning-banner"><CircleAlert size={22} /><div><strong>A little attention makes a difference</strong><p>{below} {below === 1 ? 'subject is' : 'subjects are'} below the 75% attendance requirement. Attend your upcoming classes to get back on track.</p></div></div>}<div className="attendance-summary card"><div className="attendance-summary-main"><span className="eyebrow">OVERALL ATTENDANCE</span><strong>{percentage(data.overall)}</strong><Progress value={data.overall} warning={belowAttendanceTarget(data)} /><small>Target attendance: 75%</small></div><div className="attendance-totals"><div><span className="count-icon attended"><Check size={20} /></span><strong>{data.present || 0}</strong><span>Classes attended</span></div><div><span className="count-icon missed"><X size={20} /></span><strong>{data.absent || 0}</strong><span>Classes missed</span></div><div><span className="count-icon"><BookOpen size={20} /></span><strong>{data.total || 0}</strong><span>Total conducted</span></div></div></div><section className="card"><CardHeading title="Subject-wise attendance" text="Sorted from lowest to highest, so you know where to focus." /><SubjectBars subjects={subjects} detailed /></section><section className="card section-gap"><CardHeading title="Your attendance history" text="A record of your recent classes." /><div className="table-toolbar"><div className="filter-chips">{['All', 'Present', 'Absent', 'NotMarked', 'NoLecture'].map((value) => <button key={value} className={historyFilter === value ? 'selected' : ''} onClick={() => setHistoryFilter(value)}>{({NotMarked: 'Not marked', NoLecture: 'No lecture'})[value] || value}</button>)}</div></div>{history.length ? <div className="table-scroll"><table><thead><tr><th>Date</th><th>Subject</th><th>Status</th></tr></thead><tbody>{history.map((record) => <tr key={record._id}><td>{formatDate(record.date, { year: 'numeric' })}</td><td><strong>{record.subject?.name}</strong><small>{record.subject?.code}</small></td><td><Status value={record.status} /></td></tr>)}</tbody></table></div> : <Empty title="No matching attendance records" text="Try another status, or come back after your classes have been marked." icon={ClipboardCheck} />}<p className="card-footnote">Only Present and Absent classes count toward your attendance percentage. Unmarked classes and days without a lecture are excluded.</p></section></>;
  }}</Resource></>;
}

function Timetable() {
  const resource = useResource('/timetable');
  const academicDay = useContext(AcademicDay);
  const currentDay = formatDate(`${academicDay}T00:00:00+05:30`, { day: undefined, month: undefined, weekday: 'short' });
  return <><PageTitle title="Find your weekly rhythm." description="Your classes, teachers, and rooms. A little planning for the week ahead."><span className="academic-pill"><Clock3 size={14} />Monday – Saturday</span></PageTitle><Resource resource={resource}>{(slots) => {
    if (!slots.length) return <section className="card"><Empty title="Your timetable is on its way" text="Once your college publishes class timings, your week will take shape here." icon={CalendarDays} /></section>;
    const periods = [...new Set(slots.map((s) => s.period))].sort((a, b) => Number(a) - Number(b));
    return <section className="card timetable-card"><div className="timetable-legend"><span><i />Today</span><span>All timings are in IST</span></div><div className="table-scroll"><table className="timetable"><thead><tr><th>Period</th>{days.map((day) => <th className={currentDay === day ? 'today-col' : ''} key={day}>{day}{currentDay === day && <small>Today</small>}</th>)}</tr></thead><tbody>{periods.map((period) => <tr key={period}><td className="period-cell"><span>{String(period).padStart(2, '0')}</span>Period</td>{days.map((day) => { const matches = slots.filter((s) => s.day === day && String(s.period) === String(period)); return <td className={currentDay === day ? 'today-col' : ''} key={day}>{matches.length ? matches.map((slot) => <div className="class-slot" key={slot._id}><span className="slot-code">{slot.subject?.code}</span><strong>{slot.subject?.name || 'Subject to be assigned'}</strong><span className="slot-time">{slot.startTime} – {slot.endTime}</span><span>{slot.teacher?.name || 'Teacher to be assigned'}</span><span className="slot-room"><MapPin size={12} />{slot.room || 'Room TBA'}</span></div>) : <span className="free-period">—</span>}</td>; })}</tr>)}</tbody></table></div></section>;
  }}</Resource></>;
}

function Marks() {
  const resource = useResource('/marks');
  const [exam, setExam] = useState('All examinations');
  return <><PageTitle title="Progress you can see." description="Every result is a step forward. Here’s how your learning adds up." /><Resource resource={resource}>{(marks) => {
    const exams = [...new Set(marks.map((m) => m.exam))];
    const filtered = marks.filter((m) => exam === 'All examinations' || m.exam === exam);
    const groups = Object.groupBy ? Object.groupBy(filtered, (m) => m.subject?._id || m.subject?.name) : filtered.reduce((a, m) => { (a[m.subject?._id || m.subject?.name] ||= []).push(m); return a; }, {});
    return <><div className="marks-overview"><div><span className="eyebrow">YOUR RESULTS AT A GLANCE</span><strong>{percentage(marksPercentage(filtered))}</strong><p>Combined score · {filtered.length} assessment records</p></div><span className="marks-overview-icon"><GraduationCap size={72} strokeWidth={1.3} /></span></div><div className="content-toolbar"><h2>Subject results</h2><label className="select-label" htmlFor="examination-filter"><span>Examination</span><select id="examination-filter" aria-label="Examination" value={exam} onChange={(e) => setExam(e.target.value)}><option>All examinations</option>{exams.map((e) => <option key={e}>{e}</option>)}</select></label></div>{filtered.length ? <div className="marks-grid">{Object.values(groups).map((group) => <section className="card mark-subject-card" key={group[0].subject?._id || group[0].subject?.name}><div className="mark-subject-title"><span className="subject-tile"><BookOpen size={22} /></span><div><span className="eyebrow">{group[0].subject?.code}</span><h2>{group[0].subject?.name}</h2></div></div><div className="table-scroll"><table><thead><tr><th>Examination</th><th>Marks</th><th>Percentage</th></tr></thead><tbody>{group.map((mark) => <tr key={mark._id}><td>{mark.exam}</td><td><strong>{mark.obtained}</strong><span className="muted"> / {mark.max}</span></td><td><span className="score-badge">{percentage(mark.percentage ?? marksPercentage([mark]))}</span></td></tr>)}</tbody></table></div></section>)}</div> : <section className="card"><Empty title="Your results are on their way" text="Published examination marks will appear here, organized by subject." icon={FileText} /></section>}</>;
  }}</Resource></>;
}

function Syllabus() {
  const resource = useResource('/syllabus');
  return <><PageTitle title="A roadmap for your curiosity." description="Know what’s ahead. Explore your subjects, one topic at a time." /><Resource resource={resource}>{(entries) => entries.length ? <div className="syllabus-list">{entries.map((entry, i) => <details className="card syllabus-item" key={entry._id} open={i === 0}><summary><span className="subject-tile"><BookOpen size={22} /></span><span className="syllabus-title"><span className="eyebrow">{entry.subject?.code}</span><strong>{entry.subject?.name}</strong><small>{entry.title}</small></span><span className="topic-count">{entry.topics?.length || 0} topics</span><ChevronDown size={19} /></summary><div className="syllabus-body">{entry.topics?.length ? <ol>{entry.topics.map((topic, j) => <li key={`${j}-${topic}`}><span>{String(j + 1).padStart(2, '0')}</span><p>{topic}</p></li>)}</ol> : <p className="muted">Topics haven’t been published for this subject yet.</p>}{safeLink(entry.link) && <a className="button secondary" href={entry.link} target="_blank" rel="noreferrer">Open learning resource <ExternalLink size={15} /></a>}</div></details>)}</div> : <section className="card"><Empty title="Your learning roadmap is coming" text="Your subject syllabus will appear here once your teachers publish it." /></section>}</Resource></>;
}

function Calendar() {
  const resource = useResource('/calendar');
  const [type, setType] = useState('all');
  return <><PageTitle title="Good things on the horizon." description="Make a little space for important dates, campus moments, and well-earned breaks." /><div className="filter-chips page-filters">{['all', 'holiday', 'event', 'exam'].map((value) => <button key={value} className={type === value ? 'selected' : ''} onClick={() => setType(value)}>{value === 'all' ? 'All dates' : `${value[0].toUpperCase()}${value.slice(1)}s`}</button>)}</div><Resource resource={resource}>{(entries) => {
    const filtered = entries.filter((e) => type === 'all' || e.type === type).sort((a, b) => new Date(a.date) - new Date(b.date));
    const groups = filtered.reduce((acc, entry) => { const month = formatDate(entry.date, { day: undefined, month: 'long', year: 'numeric' }); (acc[month] ||= []).push(entry); return acc; }, {});
    return filtered.length ? <div className="calendar-months">{Object.entries(groups).map(([month, items]) => <section key={month}><h2 className="month-heading"><CalendarDays size={18} />{month}<span>{items.length} {items.length === 1 ? 'date' : 'dates'}</span></h2><div className="card calendar-list">{items.map((entry) => <div className={`calendar-entry entry-${entry.type}`} key={entry._id}><div className="calendar-date"><strong>{formatDate(entry.date, { day: '2-digit', month: undefined })}</strong><span>{formatDate(entry.date, { day: undefined, month: 'short' })}</span></div><div><span className={`category category-${entry.type}`}>{entry.type}</span><h3>{entry.title}</h3><p>{formatDate(entry.date, { weekday: 'long', year: 'numeric' })}</p></div><span className="calendar-entry-icon">{entry.type === 'holiday' ? <Sparkles size={22} /> : entry.type === 'exam' ? <FileText size={22} /> : <CalendarDays size={22} />}</span></div>)}</div></section>)}</div> : <section className="card"><Empty title="A little room on the calendar" text="No dates match this filter. Check another category for upcoming college dates." icon={CalendarDays} /></section>;
  }}</Resource></>;
}

function Circulars() {
  const resource = useResource('/circulars');
  const [type, setType] = useState('circular');
  const [search, setSearch] = useState('');
  return <><PageTitle title="Stay in the know." description="Campus conversations, important updates, and moments worth showing up for." /><div className="content-toolbar circulars-toolbar"><div className="tab-list" role="tablist" aria-label="Notice categories">{['circular', 'news', 'event'].map((value) => <button key={value} role="tab" aria-selected={type === value} className={type === value ? 'selected' : ''} onClick={() => setType(value)}>{value === 'circular' ? 'Circulars' : value === 'news' ? 'News' : 'Events'}</button>)}</div><label className="search-field" htmlFor="notice-search"><Search size={17} aria-hidden="true" /><input id="notice-search" type="search" placeholder="Search updates…" aria-label="Search notices" value={search} onChange={(e) => setSearch(e.target.value)} /></label></div><Resource resource={resource}>{(items) => {
    const filtered = items.filter((c) => c.type === type && `${c.title} ${c.body}`.toLowerCase().includes(search.toLowerCase())).sort((a, b) => new Date(b.date) - new Date(a.date));
    return filtered.length ? <div className="circular-list">{filtered.map((item, i) => <details className="card circular-item" key={item._id} open={i === 0}><summary><span className="circular-icon">{type === 'event' ? <CalendarDays size={21} /> : type === 'news' ? <Sparkles size={21} /> : <Bell size={21} />}</span><div><span className="circular-meta"><span className={`category category-${item.type}`}>{item.type}</span><span>{formatDate(item.date, { year: 'numeric' })}</span></span><h2>{item.title}</h2></div><ChevronDown size={20} /></summary><div className="circular-body"><p>{item.body}</p><span>Published by the college office</span></div></details>)}</div> : <section className="card"><Empty title={search ? 'No matching updates' : 'You’re all caught up'} text={search ? 'Try a different search term to find the update you’re looking for.' : 'New updates from your college will appear here.'} icon={Bell} /></section>;
  }}</Resource></>;
}

function DetailFields({ fields }) {
  return <dl className="detail-fields">{fields.map(([label, value]) => <div key={label} className={label === 'Address' ? 'full-field' : ''}><dt>{label}</dt><dd>{value || 'Not provided'}</dd></div>)}</dl>;
}
function Profile() {
  const { student } = useContext(Auth);
  return <><PageTitle title="A little about you." description="Your personal and academic details, together in one place."><Link className="button secondary" to="/settings"><Settings size={16} />Account settings</Link></PageTitle><section className="card profile-banner"><span className="avatar profile-avatar">{initials(student.name)}</span><div><span className="eyebrow">STUDENT PROFILE</span><h2>{student.name}</h2><p>{student.batch} · Section {student.section} · Year {student.year}</p></div><span className="student-id"><GraduationCap size={16} />{student.admissionNo}</span></section><div className="profile-grid"><section className="card"><CardHeading icon={GraduationCap} title="Academic details" /><DetailFields fields={[["Admission number", student.admissionNo], ['Roll number', student.rollNo], ['College enrollment ID', student.enrollmentId], ['Batch', student.batch], ['Section', student.section], ['Academic year', student.year]]} /></section><section className="card"><CardHeading icon={UserRound} title="Personal details" /><DetailFields fields={[["Full name", student.name], ['Date of birth', student.dob ? formatDate(student.dob, { year: 'numeric' }) : null], ['Mobile number', student.mobile], ['Email address', student.email], ['Address', student.address]]} /></section><section className="card family-card"><CardHeading icon={UsersRound} title="Family & guardian" text="Your support system, always close." /><DetailFields fields={[["Father’s name", student.fatherName], ['Mother’s name', student.motherName], ['Guardian’s name', student.guardianName], ['Guardian’s mobile', student.guardianMobile]]} /></section></div><p className="profile-note"><CircleAlert size={15} />Need to update a detail? <Link to="/contact">Contact your college office.</Link></p></>;
}

function SettingsPage() {
  const [currentPassword, setCurrentPassword] = useState(''), [newPassword, setNewPassword] = useState(''), [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault(); setError(''); setMessage('');
    if (newPassword !== confirm) { setError('Your new passwords don’t match. Please try again.'); return; }
    if (newPassword.length < 6) { setError('Choose a password with at least 6 characters.'); return; }
    if (newPassword === currentPassword) { setError('Choose a different password from your current one.'); return; }
    setBusy(true);
    try { const result = await api('/auth/change-password', { method: 'POST', body: { currentPassword, newPassword } }); setMessage(result.message || 'Your password has been updated.'); setCurrentPassword(''); setNewPassword(''); setConfirm(''); }
    catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  return <><PageTitle title="Make yourself at home." description="A few settings to keep your account in your hands." /><section className="card settings-card"><CardHeading icon={ShieldCheck} title="Change password" text="Choose a password that’s easy for you to remember and hard for others to guess." /><form className="settings-form" onSubmit={submit}><label htmlFor="current-password">Current password</label><input id="current-password" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required /><label htmlFor="new-password">New password</label><input id="new-password" type="password" autoComplete="new-password" aria-describedby="password-guidance" minLength={6} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required /><small id="password-guidance">At least 6 characters.</small><label htmlFor="confirm-password">Confirm new password</label><input id="confirm-password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />{error && <div className="form-message error" role="alert">{error}</div>}{message && <div className="form-message success" role="status"><Check size={16} />{message}</div>}<button className="button primary" disabled={busy}>{busy ? 'Updating password…' : 'Update password'}{!busy && <ArrowRight size={16} />}</button></form></section></>;
}

function Contact() {
  const resource = useResource('/institute');
  return <><PageTitle title="We’re a conversation away." description="A question, a little guidance, or a detail to update. Your college team is here." /><Resource resource={resource}>{(institute) => !institute || !institute.name ? <section className="card"><Empty title="Contact details are coming" text="Your college office will publish its contact information here." icon={MapPin} /></section> : <><section className="contact-banner"><div className="contact-emblem"><GraduationCap size={49} strokeWidth={1.3} /></div><span className="eyebrow">YOUR COLLEGE, YOUR COMMUNITY</span><h2>{institute.name}</h2><p>Learning together. Growing together.</p></section><div className="contact-grid"><section className="card contact-card"><span className="contact-icon"><Phone size={24} /></span><h2>Give us a call</h2><p>For a quick question or a little help.</p>{institute.phone ? <a href={`tel:${institute.phone}`}>{institute.phone}<ArrowUpRight size={16} /></a> : <span className="muted">Phone number not provided</span>}</section><section className="card contact-card"><span className="contact-icon"><Mail size={24} /></span><h2>Drop a message</h2><p>We’re happy to point you in the right direction.</p>{institute.email ? <a href={`mailto:${institute.email}`}>{institute.email}<ArrowUpRight size={16} /></a> : <span className="muted">Email address not provided</span>}</section><section className="card contact-card"><span className="contact-icon"><MapPin size={24} /></span><h2>Come say hello</h2><p>{institute.address || 'Address not provided'}</p>{safeLink(institute.website) && <a href={institute.website} target="_blank" rel="noreferrer">Visit college website<ArrowUpRight size={16} /></a>}</section></div><div className="contact-note"><ShieldCheck size={18} /><span>This workspace uses fictional college and contact details for demonstration.</span></div></>}</Resource></>;
}

function App() {
  const academicDay = useAcademicDay();
  const [student, setStudent] = useState(null);
  const [checking, setChecking] = useState(Boolean(getToken()));
  const [authError, setAuthError] = useState('');
  const logout = useCallback(() => { setToken(null); setStudent(null); setAuthError(''); }, []);
  useEffect(() => {
    const expired = () => { setStudent(null); setChecking(false); };
    window.addEventListener('instiora:session-expired', expired);
    return () => window.removeEventListener('instiora:session-expired', expired);
  }, []);
  useEffect(() => {
    if (!getToken()) return;
    api('/auth/me').then(setStudent).catch((err) => { if (getToken()) setAuthError(err.message); }).finally(() => setChecking(false));
  }, []);
  const login = async (admissionNo, password) => {
    const result = await api('/auth/login', { method: 'POST', body: { admissionNo: admissionNo.trim(), password } });
    setToken(result.token); setStudent(result.student); setAuthError('');
  };
  if (checking) return <div className="app-loading"><GraduationCap size={38} /><Loading label="Opening your workspace…" /></div>;
  if (authError) return <div className="app-loading"><div className="error-state"><CircleAlert size={28} /><h2>Your workspace is taking a moment</h2><p>{authError}</p><button className="button primary" onClick={() => window.location.reload()}>Try again</button><button className="button secondary" onClick={logout}>Back to sign in</button></div></div>;
  return <AcademicDay.Provider value={academicDay}><Auth.Provider value={{ student, login, logout }}><Routes><Route path="/login" element={<Login />} /><Route element={student ? <Layout /> : <Navigate to="/login" replace />}><Route index element={<Navigate to="/dashboard" replace />} /><Route path="/dashboard" element={<Dashboard />} /><Route path="/attendance" element={<Attendance />} /><Route path="/marks" element={<Marks />} /><Route path="/timetable" element={<Timetable />} /><Route path="/syllabus" element={<Syllabus />} /><Route path="/calendar" element={<Calendar />} /><Route path="/circulars" element={<Circulars />} /><Route path="/profile" element={<Profile />} /><Route path="/settings" element={<SettingsPage />} /><Route path="/contact" element={<Contact />} /></Route><Route path="*" element={<Navigate to={student ? '/dashboard' : '/login'} replace />} /></Routes></Auth.Provider></AcademicDay.Provider>;
}

export default App;
