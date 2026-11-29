import {
  libraryBookStatusSchema, libraryBooksQuerySchema, libraryBookUpdateSchema, libraryBookWriteSchema,
  libraryOpenReservationStatuses, libraryReservationActions, libraryReservationCreateSchema, libraryReservationsQuerySchema,
  libraryReservationUpdateSchema, type AuthUser, type LibraryBook, type LibraryReservation,
} from '@instiora/shared';
import { Router } from 'express';
import { pageOffset, parse, recordId, requireRecord, requireRole, uniqueWrite } from '../../academics/access.js';
import { writeAudit, type SessionDependencies } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { Book, BookReservation, LibraryModels } from './models.js';

interface LibraryDependencies extends SessionDependencies {
  library: LibraryModels;
  gate: (user: AuthUser, module: 'library', service?: 'library') => Promise<void>;
}

function bookView({ _id, title, author, catalogCode, totalCopies, heldCopies, shelfLocation, archived, revision }: Book): LibraryBook {
  return { id: _id.toString(), title, author, catalogCode, totalCopies, availableCopies: totalCopies - heldCopies,
    shelfLocation, archived, revision };
}

function reservationView({ _id, bookId, bookTitle, catalogCode, studentId, studentName, status, createdAt }: BookReservation): LibraryReservation {
  return {
    id: _id.toString(), bookId: bookId.toString(), bookTitle, catalogCode, studentId: studentId.toString(),
    studentName, status, createdAt: createdAt.toISOString(),
  };
}

function literalSearch(input: string) {
  return new RegExp(input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

function conflict(message: string) {
  return new AppError(409, 'CONFLICT', message);
}

export function createLibraryRouter(deps: LibraryDependencies) {
  const router = Router();
  const { instituteId, library, gate } = deps;
  const { Book, Reservation, connection } = library;
  const catalogCodeInUse = 'A book already uses this catalog code.';
  const alreadyReserved = 'You already have an open reservation for this book.';
  const reservationScope = (actor: AuthUser) => ({
    instituteId, ...(actor.role === 'student' ? { studentId: recordId(actor.id) } : {}),
  });

  router.use(async (_req, res, next) => {
    const actor = requireRole(res, 'student', 'staff', 'admin');
    await gate(actor, 'library', actor.role === 'student' ? 'library' : undefined);
    next();
  });

  router.get('/books', async (req, res) => {
    const actor = requireRole(res, 'student', 'staff', 'admin');
    const query = parse(libraryBooksQuerySchema, req.query);
    if (query.status !== 'active' && actor.role === 'student') {
      throw new AppError(403, 'FORBIDDEN', 'You do not have access to archived books.');
    }
    const search = query.q ? literalSearch(query.q) : null;
    const filter = {
      instituteId,
      ...(query.status === 'all' ? {} : { archived: query.status === 'archived' }),
      ...(search ? { $or: [{ title: search }, { author: search }, { catalogCode: search }] } : {}),
    };
    const [rows, total] = await Promise.all([
      Book.find(filter).sort({ title: 1, _id: 1 }).skip(pageOffset(query)).limit(query.limit).lean(),
      Book.countDocuments(filter),
    ]);
    res.json({ page: query.page, limit: query.limit, total, items: rows.map(bookView) });
  });

  router.post('/books', async (req, res) => {
    const actor = requireRole(res, 'staff', 'admin');
    const input = parse(libraryBookWriteSchema, req.body);
    const book = await uniqueWrite(() => connection.transaction(async (session) => {
      const [created] = await Book.create([{ ...input, instituteId }], { session });
      if (!created) throw new Error('The book insert did not return a record.');
      await writeAudit(deps, res, 'library_book_created', recordId(actor.id), session, { entityId: created._id });
      return created;
    }), catalogCodeInUse);
    res.status(201).json(bookView(book));
  });

  router.patch('/books/:id', async (req, res) => {
    const actor = requireRole(res, 'staff', 'admin');
    const id = recordId(req.params.id);
    const { revision, ...input } = parse(libraryBookUpdateSchema, req.body);
    const filter = { instituteId, _id: id };
    const book = await uniqueWrite(() => connection.transaction(async (session) => {
      const current = requireRecord(await Book.findOne(filter).session(session).lean(), 'Book');
      if (current.revision !== revision) throw conflict('The book changed. Reload it and try again.');
      if (input.totalCopies < current.heldCopies) throw conflict('There are more copies on hold than this total allows.');
      const updated = requireRecord(await Book.findOneAndUpdate(filter, {
        $set: { ...input, shelfLocation: input.shelfLocation ?? null }, $inc: { revision: 1 },
      }, { session, new: true, runValidators: true }).lean(), 'Book');
      await writeAudit(deps, res, 'library_book_updated', recordId(actor.id), session, { entityId: id });
      return updated;
    }), catalogCodeInUse);
    res.json(bookView(book));
  });

  router.patch('/books/:id/status', async (req, res) => {
    const actor = requireRole(res, 'staff', 'admin');
    const id = recordId(req.params.id);
    const { revision, archived } = parse(libraryBookStatusSchema, req.body);
    const filter = { instituteId, _id: id };
    const book = await connection.transaction(async (session) => {
      const current = requireRecord(await Book.findOne(filter).session(session).lean(), 'Book');
      if (current.revision !== revision) throw conflict('The book changed. Reload it and try again.');
      if (current.archived === archived) return current;
      if (archived && current.heldCopies > 0) throw conflict('Resolve open reservations before archiving this book.');
      const updated = requireRecord(await Book.findOneAndUpdate(filter, {
        $set: { archived }, $inc: { revision: 1 },
      }, { session, new: true }).lean(), 'Book');
      await writeAudit(deps, res, 'library_book_updated', recordId(actor.id), session, { entityId: id });
      return updated;
    });
    res.json(bookView(book));
  });

  router.get('/reservations', async (req, res) => {
    const actor = requireRole(res, 'student', 'staff', 'admin');
    const query = parse(libraryReservationsQuerySchema, req.query);
    const search = query.q ? literalSearch(query.q) : null;
    const filter = {
      ...reservationScope(actor),
      ...(query.status ? { status: query.status } : {}),
      ...(search ? { $or: [{ bookTitle: search }, { catalogCode: search }, ...(actor.role === 'student' ? [] : [{ studentName: search }])] } : {}),
    };
    const [rows, total] = await Promise.all([
      Reservation.find(filter).sort({ createdAt: -1, _id: -1 }).skip(pageOffset(query)).limit(query.limit).lean(),
      Reservation.countDocuments(filter),
    ]);
    res.json({ page: query.page, limit: query.limit, total, items: rows.map(reservationView) });
  });

  router.post('/reservations', async (req, res) => {
    const actor = requireRole(res, 'student');
    const studentId = recordId(actor.id);
    const bookId = recordId(parse(libraryReservationCreateSchema, req.body).bookId);
    const filter = { instituteId, _id: bookId, archived: false };
    const reservation = await uniqueWrite(() => connection.transaction(async (session) => {
      const book = requireRecord(await Book.findOne(filter).session(session).lean(), 'Book');
      const previous = await Reservation.exists({
        instituteId, bookId, studentId, status: { $in: libraryOpenReservationStatuses },
      }).session(session);
      if (previous) throw conflict(alreadyReserved);
      if (book.heldCopies >= book.totalCopies) throw conflict('All copies of this book are reserved.');

      // Inventory writes and catalog edits use the same book row to serialize competing claims and stock changes.
      await Book.updateOne(filter, { $inc: { heldCopies: 1 } }, { session });
      const [created] = await Reservation.create([{
        instituteId, bookId, bookTitle: book.title, catalogCode: book.catalogCode, studentId,
        studentName: actor.displayName, status: 'reserved',
      }], { session });
      if (!created) throw new Error('The reservation insert did not return a record.');
      await writeAudit(deps, res, 'library_reservation_created', studentId, session, { entityId: created._id, studentId });
      return created;
    }), alreadyReserved);
    res.status(201).json(reservationView(reservation));
  });

  router.patch('/reservations/:id', async (req, res) => {
    const actor = requireRole(res, 'student', 'staff', 'admin');
    const id = recordId(req.params.id);
    const { status } = parse(libraryReservationUpdateSchema, req.body);
    const ownReservation = actor.role === 'student';
    if (ownReservation && status !== 'cancelled') throw new AppError(403, 'FORBIDDEN', 'Only library staff can record a collection or return.');
    const filter = { ...reservationScope(actor), _id: id };
    const reservation = await connection.transaction(async (session) => {
      const current = requireRecord(await Reservation.findOne(filter).session(session).lean(), 'Reservation');
      if (!libraryReservationActions(current.status, ownReservation).includes(status)) {
        throw conflict('This reservation can no longer be changed to the selected status.');
      }
      const updated = requireRecord(await Reservation.findOneAndUpdate(filter, { $set: { status } }, {
        session, new: true, runValidators: true,
      }).lean(), 'Reservation');
      if (status !== 'collected') {
        const adjustment = await Book.updateOne({ instituteId, _id: current.bookId, heldCopies: { $gt: 0 } }, {
          $inc: { heldCopies: -1 },
        }, { session });
        if (adjustment.modifiedCount !== 1) throw new Error('The book has no copy on hold to release.');
      }
      await writeAudit(deps, res, 'library_reservation_updated', recordId(actor.id), session, {
        entityId: id, studentId: current.studentId,
      });
      return updated;
    });
    res.json(reservationView(reservation));
  });

  return router;
}
