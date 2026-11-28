import { normalizedEmailSchema, objectIdSchema, roleSchema, usernameSchema } from '@instiora/shared';
import { z } from 'zod';
import { AppError } from '../errors.js';

export const registrationRowLimit = 100;
export const smsNumberSchema = z.string().trim().regex(/^\+[1-9][0-9]{6,14}$/, 'Use an international phone number, such as +919876543210.');

const columns = ['username', 'displayName', 'email', 'role', 'admissionNumber', 'batchId', 'phone'] as const;
const canonicalColumns = new Map<string, string>(columns.map((name) => [name.toLowerCase(), name]));

export const registrationRowSchema = z.object({
  username: usernameSchema,
  displayName: z.string().trim().min(1, 'Enter a display name.').max(160),
  email: normalizedEmailSchema.optional(),
  role: roleSchema.default('student'),
  admissionNumber: z.string().trim().max(50).optional(),
  batchId: objectIdSchema.optional(),
  phone: z.string().trim().min(5).max(30).regex(/^[+\d][\d ()-]+$/, 'Enter a phone number.').optional(),
}).strict();

function invalidCsv(message: string): never {
  throw new AppError(400, 'INVALID_CSV', message);
}

interface CsvRecord {
  row: number;
  cells: string[];
}

function readRecords(input: string): CsvRecord[] {
  const csv = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let field = '';
  let state: 'plain' | 'quoted' | 'closed' = 'plain';
  let row = 1;
  let line = 1;

  function finishField() {
    cells.push(field);
    field = '';
    state = 'plain';
  }

  function finishRecord() {
    finishField();
    if (cells.length > 1 || cells[0]?.trim()) records.push({ row, cells });
    if (records.length > registrationRowLimit + 1) invalidCsv(`Import at most ${registrationRowLimit} rows at a time.`);
    cells = [];
    row = line + 1;
  }

  for (let index = 0; index < csv.length; index += 1) {
    const char = csv[index]!;
    if (state === 'quoted') {
      if (char === '"' && csv[index + 1] === '"') {
        field += char;
        index += 1;
      } else if (char === '"') {
        state = 'closed';
      } else {
        field += char;
      }
    } else if (char === ',') {
      finishField();
    } else if (char === '\n') {
      finishRecord();
    } else if (state === 'plain' && field === '' && char === '"') {
      state = 'quoted';
    } else if (char === '"' || state === 'closed') {
      invalidCsv(`Check the quotes in CSV row ${row}.`);
    } else {
      field += char;
    }
    if (char === '\n') line += 1;
  }
  if (state === 'quoted') invalidCsv(`Close the quoted field in CSV row ${row}.`);
  finishRecord();
  return records;
}

export function readRegistrationCsv(csv: string) {
  const [header, ...records] = readRecords(csv);
  if (!header || records.length === 0) invalidCsv('Include a header and at least one account row.');
  const names = header.cells.map((value) => canonicalColumns.get(value.trim().toLowerCase()));
  if (names.some((name) => !name) || new Set(names).size !== names.length) {
    invalidCsv(`Use unique CSV headers from ${columns.join(', ')}.`);
  }
  if (!names.includes('username') || !names.includes('displayName')) {
    invalidCsv('The username and displayName columns are required.');
  }
  return records.map(({ row, cells }) => ({
    row,
    values: cells.length === names.length
      ? Object.fromEntries(names.map((name, index) => [name, cells[index]?.trim() || undefined]))
      : undefined,
  }));
}
