import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { config, todayIST } from './config.js';
import { Student, Teacher, Admin, Subject, AttendanceRecord, Mark, TimetableSlot, CalendarEntry, Syllabus, Circular, Institute, models } from './models.js';

// Stable pseudo-random data makes a reseed reproducible for the current date.
let state = 20261126;
const random = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296; };
const names = [
  ['Aarav','Sharma','Rajesh','Sunita'], ['Ananya','Iyer','Suresh','Lakshmi'], ['Vihaan','Patel','Mahesh','Kavita'],
  ['Diya','Nair','Prakash','Meera'], ['Arjun','Verma','Sanjay','Pooja'], ['Ishita','Reddy','Venkat','Padma'],
  ['Kabir','Khan','Imran','Ayesha'], ['Meera','Joshi','Nitin','Neha'], ['Aditya','Singh','Vikram','Anita'],
  ['Sara','Thomas','Joseph','Mary'], ['Rohan','Gupta','Anil','Rekha'], ['Kavya','Menon','Ravi','Geetha'],
  ['Dev','Kulkarni','Ajay','Madhuri'], ['Saanvi','Desai','Kiran','Rupal'], ['Aryan','Das','Subhash','Mita'],
  ['Nisha','Rao','Mohan','Shanti'], ['Reyansh','Mehta','Paresh','Nisha'], ['Tara','Banerjee','Arindam','Rina'],
  ['Dhruv','Chopra','Amit','Seema'], ['Aditi','Pillai','Sankar','Latha'], ['Yash','Shah','Hitesh','Bina'],
  ['Riya','Kapoor','Deepak','Sonia'], ['Siddharth','Bose','Abhijit','Aparna'], ['Zoya','Ali','Farhan','Sana'],
  ['Pranav','Bhat','Ganesh','Vidya'], ['Avni','Saxena','Manoj','Ritu'], ['Harsh','Malhotra','Rakesh','Alka'],
  ['Pihu','Chatterjee','Debashish','Swati'], ['Neel','Krishnan','Hari','Uma'], ['Myra','Sethi','Rohit','Simran'],
];

try {
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 });
  const seedDay = todayIST();
  const dateOffset = (days) => {
    const date = new Date(`${seedDay}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date;
  };
  console.log('Connected. Resetting only the eleven Instiora application collections.');
  for (const model of models) await model.deleteMany({});
  await Promise.all(models.map(model => model.init()));
  const subjects = await Subject.insertMany([
    { name: 'Python Programming', code: 'BCA101' }, { name: 'Database Management', code: 'BCA102' },
    { name: 'Discrete Mathematics', code: 'BCA103' }, { name: 'Web Development', code: 'BCA104' },
    { name: 'Business Communication', code: 'BCA105' }, { name: 'Introduction to AI', code: 'BCA106' },
  ]);
  const passwordHash = await bcrypt.hash('demo123', 10);
  const teachers = await Teacher.insertMany([
    { employeeId: 'T001', name: 'Dr. Priya Menon', subjects: [subjects[0]._id, subjects[5]._id], passwordHash },
    { employeeId: 'T002', name: 'Prof. Rahul Sinha', subjects: [subjects[1]._id], passwordHash },
    { employeeId: 'T003', name: 'Dr. Sneha Kulkarni', subjects: [subjects[2]._id], passwordHash },
    { employeeId: 'T004', name: 'Prof. Karthik Rao', subjects: [subjects[3]._id], passwordHash },
    { employeeId: 'T005', name: 'Prof. Fatima Khan', subjects: [subjects[4]._id], passwordHash },
  ]);
  await Admin.create({ username: 'admin', passwordHash: await bcrypt.hash('admin123', 10) });
  const locations = ['Bengaluru, Karnataka', 'Pune, Maharashtra', 'Chennai, Tamil Nadu', 'Hyderabad, Telangana', 'Mysuru, Karnataka'];
  const students = await Student.insertMany(names.map(([first, last, father, mother], index) => ({
    admissionNo: `S${String(index + 1).padStart(3, '0')}`, name: `${first} ${last}`, rollNo: `BCA${String(index + 1).padStart(3, '0')}`,
    enrollmentId: `INST${index < 15 ? '24' : '25'}${String(index + 101).padStart(4, '0')}`,
    batch: index < 15 ? 'BCA 2024' : 'BCA 2025', section: index % 2 ? 'B' : 'A', year: index % 3 + 1,
    dob: new Date(Date.UTC(2004 + index % 3, index % 12, index % 25 + 1)),
    fatherName: `${father} ${last}`, motherName: `${mother} ${last}`, guardianName: `${father} ${last}`,
    guardianMobile: `91000${String(index + 1).padStart(5, '0')}`, mobile: `92000${String(index + 1).padStart(5, '0')}`,
    email: `${first.toLowerCase()}.${last.toLowerCase()}@student.instiora.demo`,
    address: `${index + 12}, Sample Residency, ${['Indiranagar', 'Shivaji Nagar', 'Anna Nagar', 'Jubilee Hills', 'Vijayanagar'][index % 5]}, ${locations[index % 5]}`, passwordHash,
  })));
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const times = [['09:00','09:50'], ['10:00','10:50'], ['11:15','12:05'], ['13:00','13:50']];
  const groups = [['BCA 2024','A'], ['BCA 2024','B'], ['BCA 2025','A'], ['BCA 2025','B']];
  const slots = [];
  groups.forEach(([batch, section], groupIndex) => days.forEach((day, dayIndex) => times.forEach(([startTime, endTime], periodIndex) => {
    const teacherIndex = (dayIndex + periodIndex + groupIndex) % 5;
    const subjectIndex = teacherIndex === 0 && (dayIndex + periodIndex) % 2 ? 5 : teacherIndex;
    slots.push({ batch, section, day, period: periodIndex + 1, subject: subjects[subjectIndex]._id, teacher: teachers[teacherIndex]._id, startTime, endTime, room: `B-${201 + groupIndex}` });
  })));
  await TimetableSlot.insertMany(slots);
  const records = [];
  for (let offset = -40; offset < 0; offset++) {
    const date = dateOffset(offset);
    const day = days[date.getUTCDay() - 1];
    if (!day) continue;
    for (const [index, student] of students.entries()) {
      for (const slot of slots.filter(slot => slot.batch === student.batch && slot.section === student.section && slot.day === day)) {
        const draw = random();
        let status = draw < (index < 6 ? 0.59 : 0.9) ? 'Present' : 'Absent';
        if (offset === -5 && String(slot.subject) === String(subjects[4]._id)) status = 'NoLecture';
        if (offset === -2 && slot.period === 4) status = 'NotMarked';
        records.push({ student: student._id, subject: slot.subject, date, status, markedBy: slot.teacher });
      }
    }
  }
  await AttendanceRecord.insertMany(records);
  const marks = [];
  for (const student of students) for (const subject of subjects) for (const [exam, max] of [['Unit Test 1', 25], ['Mid Sem', 50], ['End Sem', 100]]) {
    marks.push({ student: student._id, subject: subject._id, exam, obtained: Math.round(max * (0.48 + random() * 0.49)), max });
  }
  await Mark.insertMany(marks);
  const calendar = [
    [-14,'event','Innovation and Ideas Forum'], [-5,'exam','Unit Test 1 review'], [2,'event','AI and Robotics Workshop'],
    [5,'holiday','College Foundation Day'], [8,'exam','Mid Semester Examinations'], [12,'event','Campus Career Fair'],
    [16,'holiday','Winter Study Break'], [20,'event','Inter-college Cultural Fest'], [24,'exam','Practical Assessment'],
    [29,'holiday','Winter Vacation Begins'], [37,'event','New Semester Orientation'], [45,'exam','End Semester Examinations'],
  ];
  await CalendarEntry.insertMany(calendar.map(([offset, type, title]) => ({ date: dateOffset(offset), type, title })));
  const topicGroups = [
    ['Python fundamentals and control flow', 'Functions, modules and packages', 'Object-oriented programming', 'Files, exceptions and data processing'],
    ['Relational models and ER diagrams', 'SQL queries, joins and aggregation', 'Normalization and constraints', 'Transactions, indexing and recovery'],
    ['Sets, relations and functions', 'Logic and proof techniques', 'Combinatorics and probability', 'Graphs and trees'],
    ['Semantic HTML and accessible forms', 'CSS layouts and responsive design', 'JavaScript and the DOM', 'React components and REST APIs'],
    ['Professional writing and email', 'Presentation and public speaking', 'Listening and interpersonal skills', 'Team communication and interviews'],
    ['Introduction to intelligent systems', 'Search and problem solving', 'Machine learning foundations', 'Ethics, fairness and responsible AI'],
  ];
  await Syllabus.insertMany(subjects.map((subject, index) => ({ subject: subject._id, title: `${subject.name} — course outline`, topics: topicGroups[index], link: '' })));
  const circulars = [
    ['circular','Mid-semester examination guidelines','Bring your college ID and arrive 20 minutes before the examination. The detailed schedule is available in the academic calendar.'],
    ['news','Student innovation lab opens','The new innovation lab in Block B is now open for supervised projects, Monday to Saturday. Register with your class coordinator.'],
    ['event','Build your first AI project','Join the Computer Applications department for a hands-on workshop. Bring a laptop; all learning materials will be provided.'],
    ['circular','Library lending hours extended','The library will remain open until 7 PM during examination preparation. Please return or renew overdue books.'],
    ['news','Campus coding team wins regional round','Congratulations to the Instiora coding club on qualifying for the regional programming finals.'],
    ['event','Career conversations with alumni','Meet alumni working in software, analytics and product design. The session will be held in the seminar hall.'],
    ['circular','Attendance review and mentoring','Students with attendance below 75% should meet their faculty mentor this week to discuss an attendance improvement plan.'],
    ['event','Cultural fest registrations open','Register your team for music, theatre, debate and design events through your class representative.'],
  ];
  await Circular.insertMany(circulars.map(([type, title, body], index) => ({ type, title, body, date: dateOffset(-index) })));
  await Institute.create({ name: 'Instiora Institute of Technology', phone: '+91 80 5550 0100', email: 'hello@instiora.demo', address: '42, Knowledge Park, Whitefield, Bengaluru, Karnataka 560066, India', website: 'https://example.com' });
  const counts = Object.fromEntries(await Promise.all(models.map(async model => [model.collection.name, await model.countDocuments()])));
  const atRisk = await AttendanceRecord.aggregate([
    { $match: { status: { $in: ['Present', 'Absent'] } } },
    { $group: { _id: '$student', total: { $sum: 1 }, present: { $sum: { $cond: [{ $eq: ['$status', 'Present'] }, 1, 0] } } } },
    { $match: { $expr: { $lt: [{ $divide: ['$present', '$total'] }, 0.75] } } },
  ]);
  console.log(JSON.stringify({ counts, atRiskStudents: atRisk.length, date: seedDay }, null, 2));
  console.log('Seed complete. Student S001/demo123; teacher T001/demo123; admin admin/admin123. All records are fictional.');
} catch (error) {
  console.error(`Seed failed: ${error.message}`);
  process.exitCode = 1;
} finally { await mongoose.disconnect(); }
