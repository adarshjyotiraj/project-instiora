import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeAttendance } from './attendance.js';

test('counts only recorded Present and Absent, sorts subjects, and uses weighted overall percentage', () => {
  const subjects = [{ _id: 'python', name: 'Python' }, { _id: 'dbms', name: 'DBMS' }, { _id: 'new', name: 'New course' }];
  const records = [
    ...Array.from({ length: 3 }, () => ({ subject: 'python', status: 'Present' })),
    { subject: 'python', status: 'Absent' }, { subject: 'python', status: 'NotMarked' },
    { subject: 'python', status: 'NoLecture' }, { subject: 'dbms', status: 'Absent' },
  ];
  const result = summarizeAttendance(records, subjects);
  assert.equal(result.overall, 60);
  assert.equal(result.total, 5);
  assert.equal(result.present, 3);
  assert.equal(result.belowThreshold, 1);
  assert.equal(result.subjects.find(row => row.subject._id === 'python').percentage, 75);
  assert.equal(result.subjects[0].percentage, 0);
});
test('empty attendance has no false warning or invalid number', () => {
  const result = summarizeAttendance([], [{ _id: 'new', name: 'New course' }]);
  assert.equal(result.overall, 0);
  assert.equal(result.total, 0);
  assert.equal(result.belowThreshold, 0);
});

test('half-tenth attendance percentages round up after scaling the count', () => {
  const subject = { _id: 'python', name: 'Python' };
  const records = Array.from({ length: 400 }, (_, index) => ({
    subject: subject._id, status: index < 201 ? 'Present' : 'Absent',
  }));
  const result = summarizeAttendance(records, [subject]);
  assert.equal(result.overall, 50.3);
  assert.equal(result.subjects[0].percentage, 50.3);
});
