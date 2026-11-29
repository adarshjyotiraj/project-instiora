import { campusModules, campusServices, galleryImageMaxBytes, galleryImageTypes, type CampusModule, type CampusService, type GalleryImageType } from '@instiora/shared';
import { Schema, type Connection, type Model, type Types } from 'mongoose';

interface ModuleRecord { instituteId: Types.ObjectId; module: CampusModule; enabled: boolean }
interface ServiceRecord { instituteId: Types.ObjectId; studentId: Types.ObjectId; service: CampusService; active: boolean }
export interface AlbumRecord {
  _id: Types.ObjectId; instituteId: Types.ObjectId; title: string; description: string; published: boolean; revision: number;
}
export interface PhotoRecord {
  _id: Types.ObjectId; instituteId: Types.ObjectId; albumId: Types.ObjectId; uploaderId: Types.ObjectId;
  alt: string; contentType: GalleryImageType; bytes: number; completedAt?: Date; expiresAt?: Date;
}

const tenant = { type: Schema.Types.ObjectId, required: true, immutable: true } as const;
const options = { strict: 'throw', timestamps: true } as const;
const moduleSchema = new Schema<ModuleRecord>({
  instituteId: tenant, module: { type: String, enum: campusModules, required: true, immutable: true },
  enabled: { type: Boolean, required: true },
}, { ...options, collection: 'institute_modules' });
moduleSchema.index({ instituteId: 1, module: 1 }, { unique: true });
const serviceSchema = new Schema<ServiceRecord>({
  instituteId: tenant, studentId: tenant, service: { type: String, enum: campusServices, required: true, immutable: true },
  active: { type: Boolean, required: true },
}, { ...options, collection: 'student_services' });
serviceSchema.index({ instituteId: 1, studentId: 1, service: 1 }, { unique: true });
const albumSchema = new Schema<AlbumRecord>({
  instituteId: tenant, title: { type: String, required: true, maxlength: 120 },
  description: { type: String, maxlength: 1_000, default: '' }, published: { type: Boolean, required: true },
  revision: { type: Number, default: 0, min: 0, required: true },
}, { ...options, collection: 'gallery_albums' });
albumSchema.index({ instituteId: 1, _id: -1 });
albumSchema.index({ instituteId: 1, published: 1, _id: -1 });
const photoSchema = new Schema<PhotoRecord>({
  instituteId: tenant, albumId: tenant, uploaderId: tenant,
  alt: { type: String, required: true, maxlength: 240 },
  contentType: { type: String, enum: galleryImageTypes, required: true },
  bytes: { type: Number, min: 1, max: galleryImageMaxBytes, required: true }, completedAt: Date, expiresAt: Date,
}, { ...options, collection: 'gallery_photos' });
photoSchema.index({ instituteId: 1, albumId: 1, _id: 1 }, { partialFilterExpression: { completedAt: { $exists: true }, expiresAt: null } });
photoSchema.index({ instituteId: 1, expiresAt: 1 });

export function createCampusModels(connection: Connection) {
  function model<T>(name: string, schema: Schema<T>) {
    return (connection.models[name] as Model<T> | undefined) ?? connection.model(name, schema);
  }
  const models = {
    InstituteModule: model('InstituteModule', moduleSchema), StudentService: model('StudentService', serviceSchema),
    GalleryAlbum: model('GalleryAlbum', albumSchema), GalleryPhoto: model('GalleryPhoto', photoSchema),
  };
  return { ...models, async initialize() { await Promise.all(Object.values(models).map((entry) => entry.init())); } };
}
export type CampusModels = ReturnType<typeof createCampusModels>;
