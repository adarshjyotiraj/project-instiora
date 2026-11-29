import {
  libraryAuthorLimit, libraryCatalogCodeLimit, libraryCopyLimit, libraryOpenReservationStatuses,
  libraryReservationStatuses, libraryShelfLimit, libraryTitleLimit, type LibraryReservationStatus,
} from '@instiora/shared';
import { Schema, type Connection, type Model, type Types } from 'mongoose';

interface StoredRecord { _id: Types.ObjectId; instituteId: Types.ObjectId; createdAt: Date; updatedAt: Date }

export interface Book extends StoredRecord {
  title: string;
  author: string;
  catalogCode: string;
  totalCopies: number;
  heldCopies: number;
  shelfLocation?: string | null;
  archived: boolean;
  revision: number;
}

export interface BookReservation extends StoredRecord {
  bookId: Types.ObjectId;
  bookTitle: string;
  catalogCode: string;
  studentId: Types.ObjectId;
  studentName: string;
  status: LibraryReservationStatus;
}

const reference = { type: Schema.Types.ObjectId, required: true, immutable: true } as const;
const text = (maxlength: number) => ({ type: String, required: true, trim: true, maxlength } as const);
const options = (collection: string) => ({ collection, timestamps: true, strict: 'throw', autoIndex: true } as const);

const bookSchema = new Schema<Book>({
  instituteId: reference,
  title: text(libraryTitleLimit),
  author: text(libraryAuthorLimit),
  catalogCode: { ...text(libraryCatalogCodeLimit), uppercase: true },
  totalCopies: { type: Number, required: true, min: 0, max: libraryCopyLimit },
  heldCopies: { type: Number, required: true, default: 0, min: 0, max: libraryCopyLimit },
  shelfLocation: { type: String, trim: true, maxlength: libraryShelfLimit, default: null },
  archived: { type: Boolean, required: true, default: false },
  revision: { type: Number, required: true, default: 0, min: 0 },
}, options('campus_library_books'));
bookSchema.index({ instituteId: 1, catalogCode: 1 }, { unique: true });
bookSchema.index({ instituteId: 1, archived: 1, title: 1, _id: 1 });
bookSchema.index({ instituteId: 1, title: 1, _id: 1 });

const reservationSchema = new Schema<BookReservation>({
  instituteId: reference,
  bookId: reference,
  bookTitle: { ...text(libraryTitleLimit), immutable: true },
  catalogCode: { ...text(libraryCatalogCodeLimit), immutable: true },
  studentId: reference,
  studentName: { ...text(160), immutable: true },
  status: { type: String, required: true, enum: [...libraryReservationStatuses] },
}, options('campus_library_reservations'));
reservationSchema.index({ instituteId: 1, bookId: 1, studentId: 1 }, {
  unique: true,
  partialFilterExpression: { status: { $in: [...libraryOpenReservationStatuses] } },
});
reservationSchema.index({ instituteId: 1, createdAt: -1, _id: -1 });
reservationSchema.index({ instituteId: 1, status: 1, createdAt: -1, _id: -1 });
reservationSchema.index({ instituteId: 1, studentId: 1, createdAt: -1, _id: -1 });
reservationSchema.index({ instituteId: 1, studentId: 1, status: 1, createdAt: -1, _id: -1 });

export function createLibraryModels(connection: Connection) {
  const models = {
    Book: (connection.models.CampusLibraryBook as Model<Book> | undefined)
      ?? connection.model('CampusLibraryBook', bookSchema),
    Reservation: (connection.models.CampusLibraryReservation as Model<BookReservation> | undefined)
      ?? connection.model('CampusLibraryReservation', reservationSchema),
  };
  return {
    ...models,
    connection,
    async initialize() {
      await Promise.all(Object.values(models).map((recordModel) => recordModel.init()));
    },
  };
}

export type LibraryModels = ReturnType<typeof createLibraryModels>;
