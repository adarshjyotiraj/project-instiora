import { Schema, type Connection, type Types } from 'mongoose';

interface TransportRecord {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
}

export interface Vehicle extends TransportRecord {
  registrationNo: string;
  label: string;
  active: boolean;
}

export interface Route extends TransportRecord {
  code: string;
  name: string;
  vehicleId: Types.ObjectId;
  active: boolean;
}

export interface RouteStop extends TransportRecord {
  routeId: Types.ObjectId;
  name: string;
  position: number;
  pickupTime: string;
  location?: string;
  active: boolean;
}

interface TransportAssignment extends TransportRecord {
  studentId: Types.ObjectId;
  stopId: Types.ObjectId;
}

const reference = { type: Schema.Types.ObjectId, required: true } as const;
const immutableReference = { ...reference, immutable: true } as const;
const active = { type: Boolean, required: true, default: true } as const;
const instituteId = immutableReference;
const requiredText = (maxlength: number) => ({ type: String, required: true, trim: true, maxlength }) as const;
const options = { timestamps: true, strict: 'throw' } as const;

const vehicleSchema = new Schema<Vehicle>({
  instituteId, registrationNo: { ...requiredText(30), uppercase: true }, label: requiredText(100), active,
}, { ...options, collection: 'campus_vehicles' });
vehicleSchema.index({ instituteId: 1, registrationNo: 1 }, { unique: true });
vehicleSchema.index({ instituteId: 1, label: 1, _id: 1 });

const routeSchema = new Schema<Route>({
  instituteId, code: { ...requiredText(30), uppercase: true }, name: requiredText(100), vehicleId: reference, active,
}, { ...options, collection: 'campus_routes' });
routeSchema.index({ instituteId: 1, code: 1 }, { unique: true });
routeSchema.index({ instituteId: 1, name: 1, _id: 1 });

const stopSchema = new Schema<RouteStop>({
  instituteId, routeId: immutableReference, name: requiredText(120),
  position: { type: Number, required: true, min: 1, max: 1_000, validate: Number.isInteger },
  pickupTime: { type: String, required: true, match: /^(?:[01]\d|2[0-3]):[0-5]\d$/ },
  location: { type: String, trim: true, maxlength: 250 }, active,
}, { ...options, collection: 'campus_route_stops' });
stopSchema.index({ instituteId: 1, routeId: 1, position: 1 }, { unique: true });

const assignmentSchema = new Schema<TransportAssignment>({
  instituteId, studentId: immutableReference, stopId: reference,
}, { ...options, collection: 'campus_transport_assignments' });
assignmentSchema.index({ instituteId: 1, studentId: 1 }, { unique: true });

export function createTransportModels(connection: Connection) {
  const Vehicle = connection.model('CampusVehicle', vehicleSchema);
  const Route = connection.model('CampusRoute', routeSchema);
  const RouteStop = connection.model('CampusRouteStop', stopSchema);
  const Assignment = connection.model('CampusTransportAssignment', assignmentSchema);
  return {
    Vehicle, Route, RouteStop, Assignment,
    initialize: async () => { await Promise.all([Vehicle.init(), Route.init(), RouteStop.init(), Assignment.init()]); },
  };
}

export type TransportModels = ReturnType<typeof createTransportModels>;
