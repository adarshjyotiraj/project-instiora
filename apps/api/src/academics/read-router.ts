import {
  attendanceSummaryFromCounts,
  dayPageQuerySchema,
  paginationSchema,
  subjectsBelowAttendanceThreshold,
  termPageQuerySchema,
  type AcademicAdminDashboard,
  type AcademicPage,
  type AcademicStudentAttendance,
  type AcademicStudentDashboard,
  type AcademicStudentDay,
  type AcademicSubjectAttendance,
  type AcademicTeacherDashboard,
  type AttendanceStatus,
} from '@instiora/shared';
import { Router } from 'express';
import { Types, type PipelineStage } from 'mongoose';
import type { DashboardAttendanceCounts, DashboardAttendanceSnapshot, DashboardCache } from '../dashboards/cache.js';
import { markResponses } from './records-router.js';
import {
  activeOn, batchName, findTerm, pageOffset, parse, requireRole, slotResponses, termResponse, todayInTimeZone, weekdayOf,
  type AcademicDependencies,
} from './access.js';
import type { Term, TimetableSlot } from './models.js';

type PageQuery = { page: number; limit: number };
type AttendanceFilter = { instituteId: Types.ObjectId; termId: Types.ObjectId; studentId?: Types.ObjectId };
type Count = { attended: number; missed: number };
type Counts = DashboardAttendanceCounts;
type CountGroup = { _id: { id: Types.ObjectId | null; isExtra: boolean } } & Count;

const emptyCounts = (): Counts => ({ regular: { attended: 0, missed: 0 }, extra: { attended: 0, missed: 0 } });
const toSummary = (counts: Counts) => attendanceSummaryFromCounts(counts.regular, counts.extra);

function pageOf<T>(query: PageQuery, items: T[], total: number): AcademicPage<T> {
  return { ...query, items, total };
}

async function termsOn(deps: AcademicDependencies, date: string) {
  return deps.academics.Term.find({
    instituteId: deps.instituteId,
    startsOn: { $lte: date },
    endsOn: { $gte: date },
  }).sort({ startsOn: -1, _id: 1 }).lean();
}

async function selectedTerm(deps: AcademicDependencies, date: string, termId?: string) {
  if (termId) return findTerm(deps, termId);
  return deps.academics.Term.findOne({
    instituteId: deps.instituteId,
    startsOn: { $lte: date },
    endsOn: { $gte: date },
  }).sort({ startsOn: -1, _id: 1 }).lean();
}

async function attendanceCounts(
  deps: AcademicDependencies,
  filter: AttendanceFilter,
  dimension: 'subjectId' | 'batchId',
  ids?: Types.ObjectId[],
) {
  const groups = await deps.academics.AttendanceRecord.aggregate<CountGroup>([
    { $match: { ...filter, ...(ids ? { [dimension]: { $in: ids } } : {}), status: { $in: ['Present', 'Absent'] } } },
    { $group: {
      _id: { id: '$' + dimension, isExtra: { $ifNull: ['$isExtra', false] } },
      attended: { $sum: { $cond: [{ $eq: ['$status', 'Present'] }, 1, 0] } },
      missed: { $sum: { $cond: [{ $eq: ['$status', 'Absent'] }, 1, 0] } },
    } },
  ]);
  const stats = new Map<string, Counts>();
  const overall = emptyCounts();
  for (const group of groups) {
    const key = group._id.id?.toHexString();
    const period = group._id.isExtra ? 'extra' : 'regular';
    overall[period].attended += group.attended;
    overall[period].missed += group.missed;
    if (key) {
      const counts = stats.get(key) ?? emptyCounts();
      counts[period] = { attended: group.attended, missed: group.missed };
      stats.set(key, counts);
    }
  }
  return { stats, overall };
}

async function studentAttendance(
  deps: AcademicDependencies,
  studentId: Types.ObjectId,
  term: Term | null,
  query: PageQuery,
): Promise<AcademicStudentAttendance> {
  if (!term) return { term: null, summary: toSummary(emptyCounts()), subjects: pageOf(query, [], 0), belowThreshold: 0 };

  const filter = { instituteId: deps.instituteId, studentId, termId: term._id };
  const ids = await deps.academics.Enrollment.distinct('subjectId', filter);
  const [subjects, { stats, overall }] = await Promise.all([
    deps.academics.Subject.find({ instituteId: deps.instituteId, _id: { $in: ids } }).lean(),
    attendanceCounts(deps, filter, 'subjectId', ids),
  ]);
  const rows = subjects.map((subject): AcademicSubjectAttendance => ({
    subjectId: subject._id.toHexString(),
    subjectName: subject.name,
    subjectCode: subject.code,
    ...toSummary(stats.get(subject._id.toHexString()) ?? emptyCounts()),
  }));
  rows.sort((a, b) => (a.percentage ?? Infinity) - (b.percentage ?? Infinity) ||
    a.subjectName.localeCompare(b.subjectName) || a.subjectId.localeCompare(b.subjectId));

  return {
    term: termResponse(term),
    summary: toSummary(overall),
    subjects: pageOf(query, rows.slice(pageOffset(query), pageOffset(query) + query.limit), rows.length),
    belowThreshold: subjectsBelowAttendanceThreshold(rows.map(({ percentage }) => percentage)),
  };
}

function slotMatch(deps: AcademicDependencies, terms: Term[], date: string) {
  return {
    instituteId: deps.instituteId,
    termId: { $in: terms.map(({ _id }) => _id) },
    $or: [{ extraDate: date }, { extraDate: { $exists: false }, weekday: weekdayOf(date) }],
    ...activeOn(date),
  };
}

function rosterScope(deps: AcademicDependencies, date: string) {
  return {
    $match: {
      instituteId: deps.instituteId,
      ...activeOn(date),
      $expr: { $and: [
        { $eq: ['$termId', '$$term'] },
        { $eq: ['$batchId', '$$batch'] },
        { $eq: ['$subjectId', '$$subject'] },
      ] },
    },
  };
}

const rosterFields = { term: '$termId', batch: '$batchId', subject: '$subjectId' };
const orderByClassTime: PipelineStage.Sort = { $sort: { startTime: 1, endTime: 1, _id: 1 } };

async function studentDay(
  deps: AcademicDependencies,
  studentId: Types.ObjectId,
  date: string,
  query: PageQuery,
): Promise<AcademicStudentDay> {
  const terms = await termsOn(deps, date);
  if (!terms.length) return { date, classes: pageOf(query, [], 0) };
  type Day = TimetableSlot & { attendanceStatus?: AttendanceStatus };
  const [result] = await deps.academics.TimetableSlot.aggregate<{ rows: Day[]; totals: { total: number }[] }>([
    { $match: slotMatch(deps, terms, date) },
    { $lookup: {
      from: deps.academics.Enrollment.collection.name,
      let: rosterFields,
      as: 'eligibility',
      pipeline: [rosterScope(deps, date), { $match: { studentId } }, { $limit: 1 }, { $project: { _id: 1 } }],
    } },
    { $match: { 'eligibility.0': { $exists: true } } },
    { $facet: {
      totals: [{ $count: 'total' }],
      rows: [
        orderByClassTime,
        { $skip: pageOffset(query) },
        { $limit: query.limit },
        { $lookup: {
          from: deps.academics.AttendanceRecord.collection.name,
          let: { slot: '$_id' },
          as: 'attendance',
          pipeline: [
            { $match: { instituteId: deps.instituteId, studentId, date, $expr: { $eq: ['$slotId', '$$slot'] } } },
            { $project: { _id: 0, status: 1 } },
          ],
        } },
        { $set: { attendanceStatus: { $first: '$attendance.status' } } },
        { $unset: ['eligibility', 'attendance'] },
      ],
    } },
  ]);
  const rows = result?.rows ?? [];
  const statuses = new Map(rows.map(({ _id, attendanceStatus }) => [_id.toHexString(), attendanceStatus]));
  const classes = (await slotResponses(deps, rows)).map((slot) => ({
    ...slot, status: statuses.get(slot.id) ?? 'NotMarked' as const,
  }));
  return { date, classes: pageOf(query, classes, result?.totals[0]?.total ?? 0) };
}

async function teacherDashboard(
  deps: AcademicDependencies,
  teacherId: Types.ObjectId,
  today: string,
  query: PageQuery,
): Promise<AcademicTeacherDashboard> {
  const terms = await termsOn(deps, today);
  if (!terms.length) return { today, pendingClasses: 0, classes: pageOf(query, [], 0) };
  type TeacherClass = TimetableSlot & { studentCount: number; unmarkedCount: number };
  const [result] = await deps.academics.TimetableSlot.aggregate<{
    rows: TeacherClass[];
    totals: { total: number; pendingClasses: number }[];
  }>([
    { $match: { ...slotMatch(deps, terms, today), teacherId } },
    { $lookup: {
      from: deps.academics.Enrollment.collection.name,
      let: { ...rosterFields, slot: '$_id' },
      as: 'counts',
      pipeline: [
        rosterScope(deps, today),
        { $lookup: {
          from: deps.models.User.collection.name,
          let: { student: '$studentId' },
          as: 'activeStudent',
          pipeline: [
            { $match: { instituteId: deps.instituteId, role: 'student', active: true, $expr: { $eq: ['$_id', '$$student'] } } },
            { $project: { _id: 1 } },
          ],
        } },
        { $match: { 'activeStudent.0': { $exists: true } } },
        { $lookup: {
          from: deps.academics.AttendanceRecord.collection.name,
          let: { student: '$studentId' },
          as: 'marked',
          pipeline: [
            { $match: {
              instituteId: deps.instituteId,
              date: today,
              status: { $ne: 'NotMarked' },
              $expr: { $and: [{ $eq: ['$studentId', '$$student'] }, { $eq: ['$slotId', '$$slot'] }] },
            } },
            { $project: { _id: 1 } },
          ],
        } },
        { $group: {
          _id: null,
          studentCount: { $sum: 1 },
          unmarkedCount: { $sum: { $cond: [{ $eq: [{ $size: '$marked' }, 0] }, 1, 0] } },
        } },
      ],
    } },
    { $set: {
      studentCount: { $ifNull: [{ $first: '$counts.studentCount' }, 0] },
      unmarkedCount: { $ifNull: [{ $first: '$counts.unmarkedCount' }, 0] },
    } },
    { $unset: 'counts' },
    { $facet: {
      totals: [{ $group: {
        _id: null,
        total: { $sum: 1 },
        pendingClasses: { $sum: { $cond: [{ $gt: ['$unmarkedCount', 0] }, 1, 0] } },
      } }],
      rows: [orderByClassTime, { $skip: pageOffset(query) }, { $limit: query.limit }],
    } },
  ]);
  const rows = result?.rows ?? [];
  const counts = new Map(rows.map(({ _id, studentCount, unmarkedCount }) => [_id.toHexString(), { studentCount, unmarkedCount }]));
  const classes = (await slotResponses(deps, rows)).map((slot) => ({
    ...slot, ...counts.get(slot.id)!,
  }));
  return {
    today,
    pendingClasses: result?.totals[0]?.pendingClasses ?? 0,
    classes: pageOf(query, classes, result?.totals[0]?.total ?? 0),
  };
}

async function adminDashboard(
  deps: AcademicDependencies,
  term: Term | null,
  query: PageQuery,
  cache?: DashboardCache,
): Promise<AcademicAdminDashboard> {
  if (!term) return { term: null, summary: toSummary(emptyCounts()), batches: pageOf(query, [], 0) };
  const tenant = { instituteId: deps.instituteId };
  const scope = { ...tenant, termId: term._id };
  async function loadAttendance(): Promise<DashboardAttendanceSnapshot> {
    const { stats, overall } = await attendanceCounts(deps, scope, 'batchId');
    return { overall, batches: Object.fromEntries(stats) };
  }
  const [rows, total, attendance] = await Promise.all([
    deps.academics.Batch.find(tenant).sort({ course: 1, year: 1, semester: 1, section: 1, _id: 1 })
      .skip(pageOffset(query)).limit(query.limit).lean(),
    deps.academics.Batch.countDocuments(tenant),
    cache ? cache.attendance(scope, loadAttendance) : loadAttendance(),
  ]);
  const batches = rows.map((batch) => {
    const batchId = batch._id.toHexString();
    const { attended, missed, total, percentage } = toSummary(attendance.batches[batchId] ?? emptyCounts());
    return { batchId, batchName: batchName(batch), attended, missed, total, percentage };
  });
  return { term: termResponse(term), summary: toSummary(attendance.overall), batches: pageOf(query, batches, total) };
}

export function createAcademicReadRouter(deps: AcademicDependencies, cache?: DashboardCache) {
  const router = Router();

  router.get('/student/terms', async (req, res) => {
    const student = requireRole(res, 'student');
    const query = parse(paginationSchema, req.query);
    const scope = { instituteId: deps.instituteId, studentId: new Types.ObjectId(student.id) };
    const termIds = await deps.academics.Enrollment.distinct('termId', scope);
    const filter = { instituteId: deps.instituteId, _id: { $in: termIds } };
    const [terms, total] = await Promise.all([
      deps.academics.Term.find(filter).sort({ startsOn: -1, _id: 1 }).skip(pageOffset(query)).limit(query.limit).lean(),
      deps.academics.Term.countDocuments(filter),
    ]);
    res.json(pageOf(query, terms.map(termResponse), total));
  });

  router.get('/student/dashboard', async (_req, res) => {
    const student = requireRole(res, 'student');
    const studentId = new Types.ObjectId(student.id);
    const today = todayInTimeZone(deps.timeZone);
    const query = { page: 1, limit: 8 };
    const term = await selectedTerm(deps, today);
    const [attendance, day] = await Promise.all([
      studentAttendance(deps, studentId, term, query),
      studentDay(deps, studentId, today, query),
    ]);
    res.json({ today, ...attendance, ...day } satisfies AcademicStudentDashboard);
  });

  router.get('/student/attendance', async (req, res) => {
    const student = requireRole(res, 'student');
    const { termId, ...query } = parse(termPageQuerySchema, req.query);
    const term = await selectedTerm(deps, todayInTimeZone(deps.timeZone), termId);
    res.json(await studentAttendance(deps, new Types.ObjectId(student.id), term, query));
  });

  router.get('/student/day', async (req, res) => {
    const student = requireRole(res, 'student');
    const { date = todayInTimeZone(deps.timeZone), ...query } = parse(dayPageQuerySchema, req.query);
    res.json(await studentDay(deps, new Types.ObjectId(student.id), date, query));
  });

  router.get('/student/marks', async (req, res) => {
    const student = requireRole(res, 'student');
    const { termId, ...query } = parse(termPageQuerySchema, req.query);
    const term = await selectedTerm(deps, todayInTimeZone(deps.timeZone), termId);
    if (!term) { res.json(pageOf(query, [], 0)); return; }
    const filter = { instituteId: deps.instituteId, studentId: new Types.ObjectId(student.id), termId: term._id };
    const [records, total] = await Promise.all([
      deps.academics.Mark.find(filter).sort({ assessedOn: -1, _id: -1 }).skip(pageOffset(query)).limit(query.limit).lean(),
      deps.academics.Mark.countDocuments(filter),
    ]);
    res.json(pageOf(query, await markResponses(deps, records), total));
  });

  router.get('/teacher/dashboard', async (req, res) => {
    const teacher = requireRole(res, 'teacher');
    const query = parse(paginationSchema, req.query);
    res.json(await teacherDashboard(deps, new Types.ObjectId(teacher.id), todayInTimeZone(deps.timeZone), query));
  });

  router.get('/admin/dashboard', async (req, res) => {
    requireRole(res, 'admin');
    const { termId, ...query } = parse(termPageQuerySchema, req.query);
    const term = await selectedTerm(deps, todayInTimeZone(deps.timeZone), termId);
    res.json(await adminDashboard(deps, term, query, cache));
  });

  return router;
}
