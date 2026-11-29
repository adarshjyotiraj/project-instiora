import { z } from 'zod';
import { objectIdSchema } from './academics.js';
import { paginationSchema } from './identity.js';

const text = (max: number) => z.string().trim().min(1, 'Enter a value').max(max);
const workStatus = z.boolean();
const vehicleFields = z.object({
  label: text(100),
  registrationNo: text(30).regex(/^[A-Za-z\d][A-Za-z\d -]*$/, 'Enter a valid registration number').toUpperCase(),
  active: workStatus,
}).strict();
const routeFields = z.object({
  code: text(30).regex(/^[A-Za-z\d][A-Za-z\d_-]*$/, 'Use letters, numbers, hyphens or underscores').toUpperCase(),
  name: text(100),
  vehicleId: objectIdSchema,
  active: workStatus,
}).strict();
const stopFields = z.object({
  name: text(120),
  position: z.number().int().min(1).max(1_000),
  pickupTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Choose a valid pickup time'),
  location: text(250).optional(),
  active: workStatus,
}).strict();
const hasFields = (value: object) => Object.keys(value).length > 0;
const editMessage = 'Enter at least one change';

export const transportVehicleSchema = vehicleFields.extend({ active: workStatus.default(true) });
export const transportVehicleUpdateSchema = vehicleFields.partial().refine(hasFields, editMessage);
export const transportRouteSchema = routeFields.extend({ active: workStatus.default(true) });
export const transportRouteUpdateSchema = routeFields.partial().refine(hasFields, editMessage);
export const transportStopSchema = stopFields.extend({ active: workStatus.default(true) });
export const transportStopUpdateSchema = stopFields.extend({ location: text(250).nullable() }).partial().refine(hasFields, editMessage);
export const transportSearchSchema = paginationSchema.extend({ q: text(100).optional() });
export const transportAssignmentSchema = z.object({ stopId: objectIdSchema.nullable() }).strict();

export type TransportVehicle = z.output<typeof transportVehicleSchema> & { id: string };
export type TransportRoute = z.output<typeof transportRouteSchema> & { id: string };
export type TransportStop = z.output<typeof transportStopSchema> & { id: string; routeId: string };

export type TransportAssignment = { stopId: string; stopName: string; routeId: string };
export type TransportStudent = { id: string; displayName: string; username: string; assignment: TransportAssignment | null };

export type StudentTransport =
  | { status: 'inactive' }
  | { status: 'unassigned' }
  | { status: 'active'; vehicle: TransportVehicle; route: TransportRoute; stop: TransportStop };
