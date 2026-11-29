import { z } from 'zod';
import { objectIdSchema } from './academics.js';
import { paginationSchema } from './identity.js';

export const libraryBookStatuses = ['active', 'archived', 'all'] as const;
export const libraryReservationStatuses = ['reserved', 'collected', 'returned', 'cancelled'] as const;
export const libraryOpenReservationStatuses = ['reserved', 'collected'] as const;
const libraryReservationNextStatuses = {
  reserved: ['collected', 'cancelled'],
  collected: ['returned'],
  returned: [],
  cancelled: [],
} as const satisfies Record<LibraryReservationStatus, readonly LibraryReservationStatus[]>;

export const libraryTitleLimit = 160;
export const libraryAuthorLimit = 160;
export const libraryCatalogCodeLimit = 64;
export const libraryShelfLimit = 100;
export const librarySearchLimit = 120;
export const libraryCopyLimit = 100_000;
const revision = z.number().int().nonnegative();
const text = (label: string, max: number) => z.string().trim().min(1, `Enter ${label}`).max(max);

export const libraryBookWriteSchema = z.object({
  title: text('a book title', libraryTitleLimit),
  author: text('an author', libraryAuthorLimit),
  catalogCode: z.string().trim().toUpperCase().min(1, 'Enter a catalog code').max(libraryCatalogCodeLimit),
  totalCopies: z.number().int().min(0).max(libraryCopyLimit),
  shelfLocation: text('a shelf location', libraryShelfLimit).nullable().optional(),
}).strict();
export const libraryBookUpdateSchema = libraryBookWriteSchema.extend({ revision });
export const libraryBookStatusSchema = z.object({ archived: z.boolean(), revision }).strict();
export const libraryBooksQuerySchema = paginationSchema.extend({
  q: text('a search term', librarySearchLimit).optional(),
  status: z.enum(libraryBookStatuses).default('active'),
});
export const libraryReservationCreateSchema = z.object({ bookId: objectIdSchema }).strict();
export const libraryReservationUpdateSchema = z.object({
  status: z.enum(['collected', 'returned', 'cancelled']),
}).strict();
export const libraryReservationsQuerySchema = paginationSchema.extend({
  q: text('a search term', librarySearchLimit).optional(),
  status: z.enum(libraryReservationStatuses).optional(),
});

export type LibraryBookStatus = typeof libraryBookStatuses[number];
export type LibraryReservationStatus = typeof libraryReservationStatuses[number];
export type LibraryBookWrite = z.infer<typeof libraryBookWriteSchema>;
export type LibraryReservationAction = z.infer<typeof libraryReservationUpdateSchema>['status'];

export function libraryReservationActions(status: LibraryReservationStatus, ownReservation: boolean): readonly LibraryReservationAction[] {
  const transitions = libraryReservationNextStatuses[status];
  return ownReservation ? transitions.filter((next) => next === 'cancelled') : transitions;
}

export interface LibraryBook {
  id: string;
  title: string;
  author: string;
  catalogCode: string;
  totalCopies: number;
  availableCopies: number;
  shelfLocation?: string | null;
  archived: boolean;
  revision: number;
}

export interface LibraryReservation {
  id: string;
  bookId: string;
  bookTitle: string;
  catalogCode: string;
  studentId: string;
  studentName: string;
  status: LibraryReservationStatus;
  createdAt: string;
}
