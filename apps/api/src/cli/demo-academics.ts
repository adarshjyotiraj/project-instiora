import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import { activeOn, todayInTimeZone, weekdayOf } from '../academics/access.js';
import type { AcademicModels, TimetableSlot } from '../academics/models.js';
import type { AuthModels } from '../models/auth.js';

export async function seedDemoAcademics(models: AuthModels, academics: AcademicModels, instituteId: Types.ObjectId, timeZone: string) {
  const stableId = (key: string) => new Types.ObjectId(
    createHash('sha256').update(instituteId.toHexString() + ':demo:' + key).digest('hex').slice(0, 24),
  );
  const tenant = { instituteId };
  const today = todayInTimeZone(timeZone);
  const year = today.slice(0, 4);
  const startsOn = year + '-01-01';
  const previousDay = new Date(Date.parse(today + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10);
  const historyDay = previousDay < startsOn ? today : previousDay;
  const termId = stableId('term:' + year);
  const batchId = stableId('batch');
  const [student, teacher] = await Promise.all([
    models.User.findOne({ ...tenant, username: 'demo.student', role: 'student' }).select({ _id: 1 }).lean(),
    models.User.findOne({ ...tenant, username: 'demo.teacher', role: 'teacher' }).select({ _id: 1 }).lean(),
  ]);
  if (!student || !teacher) throw new Error('Demo student and teacher accounts are required.');

  const studentId = student._id;
  const teacherId = teacher._id;
  const classes = [
    { code: 'DEMO-CS101', name: 'Foundations of Computing', startTime: '08:30', endTime: '09:30', room: 'Lab 2' },
    { code: 'DEMO-MA101', name: 'Calculus I', startTime: '10:00', endTime: '11:00', room: 'Room 14' },
  ] as const;

  await academics.connection.transaction(async (session) => {
    const options = { upsert: true, runValidators: true, session };
    const term = await academics.Term.findOneAndUpdate({ _id: termId, ...tenant }, {
      $setOnInsert: { ...tenant, name: 'Demo Term ' + year, startsOn, endsOn: year + '-12-31' },
      $inc: { revision: 1 },
    }, { ...options, new: true }).lean().orFail();
    await academics.Batch.updateOne({ _id: batchId, ...tenant }, {
      $setOnInsert: { ...tenant, course: 'BSc Computer Science (Demo)', year: 1, semester: 1, section: 'A' },
    }, options);
    await academics.StudentProfile.updateOne({ userId: studentId, ...tenant }, {
      $setOnInsert: {
        ...tenant, userId: studentId, batchId, admissionNo: 'DEMO-001', rollNo: '01', enrollmentId: 'DEMO-E001',
        dob: '2007-03-21', fatherName: 'Amit Rao', motherName: 'Priya Rao', guardianName: 'Priya Rao',
      },
    }, options);

    for (const [index, item] of classes.entries()) {
      const subjectId = stableId('subject:' + item.code);
      const scope = { ...tenant, termId, batchId, subjectId };
      const slotKey = (weekday: number) => 'slot:' + year + ':' + item.code + ':' + weekday;
      await academics.Subject.updateOne({ _id: subjectId, ...tenant }, {
        $setOnInsert: { ...tenant, name: item.name, code: item.code, type: 'core' },
      }, options);
      await academics.Enrollment.updateOne({ ...scope, studentId, activeFrom: { $exists: false } }, {
        $setOnInsert: { ...scope, studentId },
      }, options);

      for (let weekday = 1; weekday <= 7; weekday++) {
        const slot: Omit<TimetableSlot, '_id'> = {
          ...scope, teacherId, weekday, startTime: item.startTime, endTime: item.endTime, room: item.room, revision: 0,
        };
        await academics.TimetableSlot.updateOne({ _id: stableId(slotKey(weekday)), ...tenant }, { $setOnInsert: slot }, options);
      }

      const date = index === 0 ? historyDay : today;
      if (date < term.startsOn || date > term.endsOn) continue;
      const weekday = weekdayOf(date);
      const slotId = stableId(slotKey(weekday));
      const active = activeOn(date);
      if (!await academics.Enrollment.exists({ ...scope, studentId, ...active }).session(session) ||
          !await academics.TimetableSlot.exists({ _id: slotId, ...scope, weekday, ...active }).session(session)) continue;
      const record = { ...scope, studentId, slotId, date };
      await academics.AttendanceRecord.updateOne({ ...tenant, studentId, slotId, date }, {
        $setOnInsert: { ...record, status: index === 0 ? 'Present' : 'Absent', isExtra: false },
      }, options);

      if (index === 0) {
        const mark = { ...scope, studentId, slotId, title: 'Practice quiz', assessedOn: historyDay };
        await academics.Mark.updateOne(mark, { $setOnInsert: { ...mark, score: 8, maxScore: 10 } }, options);
      } else {
        const extraSlotId = stableId('extra:' + item.code + ':' + today);
        await academics.TimetableSlot.updateOne({ _id: extraSlotId, ...tenant }, {
          $setOnInsert: {
            ...scope, teacherId, weekday: weekdayOf(today), extraDate: today,
            startTime: '12:30', endTime: '13:15', room: item.room,
          },
        }, options);
        await academics.AttendanceRecord.updateOne({ ...tenant, studentId, slotId: extraSlotId, date: today }, {
          $setOnInsert: { ...scope, studentId, slotId: extraSlotId, date: today, status: 'Present', isExtra: true },
        }, options);
      }
    }
  });
}
