export function summarizeAttendance(records, subjects) {
  const rows = new Map(subjects.map(subject => [String(subject._id), { subject, present: 0, absent: 0, total: 0, percentage: 0 }]));
  for (const record of records) {
    const subject = record.subject;
    const id = String(subject?._id || subject);
    if (!rows.has(id)) continue;
    const row = rows.get(id);
    if (record.status === 'Present') row.present++;
    if (record.status === 'Absent') row.absent++;
  }
  const result = [...rows.values()].map(row => {
    row.total = row.present + row.absent;
    row.percentage = row.total ? Math.round(row.present * 1000 / row.total) / 10 : 0;
    return row;
  }).sort((a, b) => a.percentage - b.percentage || a.subject.name.localeCompare(b.subject.name));
  const present = result.reduce((sum, row) => sum + row.present, 0);
  const absent = result.reduce((sum, row) => sum + row.absent, 0);
  const total = present + absent;
  return { overall: total ? Math.round(present * 1000 / total) / 10 : 0, present, absent, total, belowThreshold: result.filter(row => row.total > 0 && row.present * 100 < 75 * row.total).length, subjects: result };
}
