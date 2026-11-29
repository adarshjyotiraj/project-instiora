import mongoose from 'mongoose';
const { Schema } = mongoose;
const ref = (name) => ({ type: Schema.Types.ObjectId, ref: name, required: true });
const required = { type: String, required: true, trim: true };
const schema = (definition, collection) => new Schema(definition, { collection, timestamps: true });

const studentSchema = schema({
  admissionNo: { ...required, unique: true }, name: required, rollNo: { ...required, unique: true },
  enrollmentId: { ...required, unique: true }, batch: required, section: required,
  year: { type: Number, min: 1, max: 3, required: true }, dob: Date,
  fatherName: String, motherName: String, guardianName: String, guardianMobile: String,
  mobile: String, email: String, address: String,
  passwordHash: { type: String, required: true, select: false },
}, 'students');
studentSchema.set('toJSON', { transform: (_doc, ret) => { delete ret.passwordHash; delete ret.__v; return ret; } });
export const Student = mongoose.model('Student', studentSchema);
export const Teacher = mongoose.model('Teacher', schema({ employeeId: { ...required, unique: true }, name: required, subjects: [ref('Subject')], passwordHash: { type: String, required: true, select: false } }, 'teachers'));
export const Admin = mongoose.model('Admin', schema({ username: { ...required, unique: true }, passwordHash: { type: String, required: true, select: false } }, 'admins'));
export const Subject = mongoose.model('Subject', schema({ name: required, code: { ...required, unique: true } }, 'subjects'));
const attendanceSchema = schema({ student: ref('Student'), subject: ref('Subject'), date: { type: Date, required: true }, status: { type: String, enum: ['Present', 'Absent', 'NotMarked', 'NoLecture'], required: true }, markedBy: ref('Teacher') }, 'attendancerecords');
attendanceSchema.index({ student: 1, subject: 1, date: 1 }, { unique: true });
export const AttendanceRecord = mongoose.model('AttendanceRecord', attendanceSchema);
const markSchema = schema({ student: ref('Student'), subject: ref('Subject'), exam: required, obtained: { type: Number, min: 0, required: true, validate: { validator(value) { return value <= this.max; }, message: 'Obtained marks cannot exceed maximum marks.' } }, max: { type: Number, min: 1, required: true } }, 'marks');
markSchema.index({ student: 1, subject: 1, exam: 1 }, { unique: true });
export const Mark = mongoose.model('Mark', markSchema);
const timetableSchema = schema({ batch: required, section: required, day: { type: String, enum: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], required: true }, period: { type: Number, min: 1, required: true }, subject: ref('Subject'), teacher: ref('Teacher'), startTime: required, endTime: required, room: required }, 'timetableslots');
timetableSchema.index({ batch: 1, section: 1, day: 1, period: 1 }, { unique: true });
export const TimetableSlot = mongoose.model('TimetableSlot', timetableSchema);
export const CalendarEntry = mongoose.model('CalendarEntry', schema({ date: { type: Date, required: true }, type: { type: String, enum: ['holiday', 'event', 'exam'], required: true }, title: required }, 'calendarentries'));
export const Syllabus = mongoose.model('Syllabus', schema({ subject: { ...ref('Subject'), unique: true }, title: required, topics: [String], link: String }, 'syllabuses'));
export const Circular = mongoose.model('Circular', schema({ type: { type: String, enum: ['circular', 'news', 'event'], required: true }, title: required, body: required, date: { type: Date, required: true } }, 'circulars'));
export const Institute = mongoose.model('Institute', schema({ name: required, phone: String, email: String, address: String, website: String }, 'institutes'));
export const models = [Student, Teacher, Admin, Subject, AttendanceRecord, Mark, TimetableSlot, CalendarEntry, Syllabus, Circular, Institute];
