import {
  paginationSchema, transportAssignmentSchema, transportRouteSchema, transportRouteUpdateSchema, transportSearchSchema,
  transportStopSchema, transportStopUpdateSchema, transportVehicleSchema, transportVehicleUpdateSchema,
  type AcademicPage, type StudentTransport, type TransportAssignment, type TransportRoute, type TransportStop,
  type TransportStudent, type TransportVehicle,
} from '@instiora/shared';
import { Router, type RequestHandler } from 'express';
import type { Types } from 'mongoose';
import { byId, pageOffset, parse, recordId, requireRecord, requireRole, uniqueWrite } from '../academics/access.js';
import type { SessionDependencies } from '../auth/context.js';
import { AppError } from '../errors.js';
import type { Route, RouteStop, TransportModels, Vehicle } from './models.js';

interface TransportDependencies extends SessionDependencies {
  transport: TransportModels;
  moduleEnabled: () => Promise<boolean>;
  studentServiceActive: (studentId: Types.ObjectId) => Promise<boolean>;
}

function vehicleView({ _id, label, registrationNo, active }: Vehicle): TransportVehicle {
  return { id: _id.toString(), label, registrationNo, active };
}

function routeView({ _id, code, name, vehicleId, active }: Route): TransportRoute {
  return { id: _id.toString(), code, name, vehicleId: vehicleId.toString(), active };
}

function stopView({ _id, routeId, name, position, pickupTime, location, active }: RouteStop): TransportStop {
  return { id: _id.toString(), routeId: routeId.toString(), name, position, pickupTime, location, active };
}

function assignmentView({ _id, routeId, name }: RouteStop): TransportAssignment {
  return { stopId: _id.toString(), routeId: routeId.toString(), stopName: name };
}

type PageQuery = Pick<AcademicPage<never>, 'page' | 'limit'>;

async function pageResult<T, V>(query: PageQuery, matches: PromiseLike<T[]>, count: PromiseLike<number>, view: (row: T) => V) {
  const [rows, total] = await Promise.all([matches, count]);
  return { ...query, total, items: rows.map(view) };
}

export function createTransportRouter(deps: TransportDependencies) {
  const router = Router();
  const { instituteId, transport: { Vehicle, Route, RouteStop, Assignment }, models: { User } } = deps;

  async function assertModuleAvailable() {
    if (!await deps.moduleEnabled()) {
      throw new AppError(404, 'CAMPUS_MODULE_DISABLED', 'Transport is disabled for this institute.');
    }
  }

  const requireManager: RequestHandler = async (_req, res, next) => {
    requireRole(res, 'admin', 'staff');
    await assertModuleAvailable();
    next();
  };

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/me', async (_req, res) => {
    const studentId = recordId(requireRole(res, 'student').id);
    await assertModuleAvailable();
    if (!await deps.studentServiceActive(studentId)) {
      res.json({ status: 'inactive' } satisfies StudentTransport);
      return;
    }
    const assignment = await Assignment.findOne({ instituteId, studentId }).lean();
    const stop = assignment && await RouteStop.findOne({ instituteId, _id: assignment.stopId, active: true }).lean();
    const route = stop && await Route.findOne({ instituteId, _id: stop.routeId, active: true }).lean();
    const vehicle = route && await Vehicle.findOne({ instituteId, _id: route.vehicleId, active: true }).lean();
    if (!(stop && route && vehicle)) {
      res.json({ status: 'unassigned' } satisfies StudentTransport);
      return;
    }
    res.json({ status: 'active', vehicle: vehicleView(vehicle), route: routeView(route), stop: stopView(stop) } satisfies StudentTransport);
  });

  router.use(requireManager);

  router.get('/vehicles', async (req, res) => {
    const query = parse(paginationSchema, req.query);
    const filter = { instituteId };
    res.json(await pageResult(query, Vehicle.find(filter).sort({ label: 1, _id: 1 })
      .skip(pageOffset(query)).limit(query.limit).lean(), Vehicle.countDocuments(filter), vehicleView));
  });

  router.post('/vehicles', async (req, res) => {
    const input = parse(transportVehicleSchema, req.body);
    const row = await uniqueWrite(() => Vehicle.create({ instituteId, ...input }), 'This registration number already exists.');
    res.status(201).json(vehicleView(row));
  });

  router.patch('/vehicles/:vehicleId', async (req, res) => {
    const input = parse(transportVehicleUpdateSchema, req.body);
    const _id = recordId(req.params.vehicleId);
    const row = await uniqueWrite(() => Vehicle.findOneAndUpdate(
      { instituteId, _id }, { $set: input }, { new: true, runValidators: true },
    ).lean().exec(), 'This registration number already exists.');
    res.json(vehicleView(requireRecord(row, 'Vehicle')));
  });

  router.get('/routes', async (req, res) => {
    const query = parse(paginationSchema, req.query);
    const filter = { instituteId };
    res.json(await pageResult(query, Route.find(filter).sort({ name: 1, _id: 1 })
      .skip(pageOffset(query)).limit(query.limit).lean(), Route.countDocuments(filter), routeView));
  });

  router.post('/routes', async (req, res) => {
    const input = parse(transportRouteSchema, req.body);
    requireRecord(await Vehicle.exists({ instituteId, _id: input.vehicleId }), 'Vehicle');
    const row = await uniqueWrite(() => Route.create({ instituteId, ...input }), 'This route code already exists.');
    res.status(201).json(routeView(row));
  });

  router.patch('/routes/:routeId', async (req, res) => {
    const input = parse(transportRouteUpdateSchema, req.body);
    const _id = recordId(req.params.routeId);
    if (input.vehicleId) requireRecord(await Vehicle.exists({ instituteId, _id: input.vehicleId }), 'Vehicle');
    const row = await uniqueWrite(() => Route.findOneAndUpdate(
      { instituteId, _id }, { $set: input }, { new: true, runValidators: true },
    ).lean().exec(), 'This route code already exists.');
    res.json(routeView(requireRecord(row, 'Route')));
  });

  router.get('/routes/:routeId/stops', async (req, res) => {
    const query = parse(paginationSchema, req.query);
    const routeId = recordId(req.params.routeId);
    requireRecord(await Route.exists({ instituteId, _id: routeId }), 'Route');
    const filter = { instituteId, routeId };
    res.json(await pageResult(query, RouteStop.find(filter).sort({ position: 1 })
      .skip(pageOffset(query)).limit(query.limit).lean(), RouteStop.countDocuments(filter), stopView));
  });

  router.post('/routes/:routeId/stops', async (req, res) => {
    const input = parse(transportStopSchema, req.body);
    const routeId = recordId(req.params.routeId);
    requireRecord(await Route.exists({ instituteId, _id: routeId }), 'Route');
    const row = await uniqueWrite(() => RouteStop.create({ instituteId, routeId, ...input }), 'This route position is already in use.');
    res.status(201).json(stopView(row));
  });

  router.patch('/routes/:routeId/stops/:stopId', async (req, res) => {
    const { location, ...changes } = parse(transportStopUpdateSchema, req.body);
    const routeId = recordId(req.params.routeId);
    const _id = recordId(req.params.stopId);
    const row = await uniqueWrite(() => RouteStop.findOneAndUpdate(
      { instituteId, routeId, _id }, {
        $set: { ...changes, ...(location && { location }) },
        ...(location === null && { $unset: { location: 1 } }),
      }, { new: true, runValidators: true },
    ).lean().exec(), 'This route position is already in use.');
    res.json(stopView(requireRecord(row, 'Route stop')));
  });

  router.get('/students', async (req, res) => {
    const { q, ...query } = parse(transportSearchSchema, req.query);
    const match = q && new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const filter = {
      instituteId, role: 'student', active: true,
      ...(match && { $or: [{ displayName: match }, { username: match }] }),
    };
    const [students, total] = await Promise.all([
      User.find(filter).select('displayName username').sort({ displayName: 1, _id: 1 })
        .skip(pageOffset(query)).limit(query.limit).lean(),
      User.countDocuments(filter),
    ]);
    const assignments = await Assignment.find({ instituteId, studentId: { $in: students.map(({ _id }) => _id) } }).lean();
    const stopsById = byId(await RouteStop.find({ instituteId, _id: { $in: assignments.map(({ stopId }) => stopId) } }).lean());
    const assignmentsByStudent = new Map(assignments.map(({ studentId, stopId }) => [studentId.toString(), stopsById.get(stopId.toString())]));
    res.json({ ...query, total, items: students.map(({ _id, displayName, username }): TransportStudent => {
      const id = _id.toString();
      const stop = assignmentsByStudent.get(id);
      return { id, displayName, username, assignment: stop ? assignmentView(stop) : null };
    }) } satisfies AcademicPage<TransportStudent>);
  });

  router.put('/students/:studentId/assignment', async (req, res) => {
    const { stopId } = parse(transportAssignmentSchema, req.body);
    const studentId = recordId(req.params.studentId);
    requireRecord(await User.exists({ instituteId, _id: studentId, role: 'student', active: true }), 'Student');
    const filter = { instituteId, studentId };
    if (stopId === null) {
      await Assignment.deleteOne(filter);
      res.json({ assignment: null });
      return;
    }
    const stop = requireRecord(await RouteStop.findOne({ instituteId, _id: stopId, active: true }).lean(), 'Active route stop');
    const route = requireRecord(await Route.findOne({ instituteId, _id: stop.routeId, active: true }).lean(), 'Active route');
    requireRecord(await Vehicle.exists({ instituteId, _id: route.vehicleId, active: true }), 'Active vehicle');
    await uniqueWrite(() => Assignment.updateOne(filter, { $set: { stopId } }, { upsert: true, runValidators: true }).exec(),
      'Another request assigned transport for this student. Refresh and try again.');
    res.json({ assignment: assignmentView(stop) });
  });

  return router;
}
