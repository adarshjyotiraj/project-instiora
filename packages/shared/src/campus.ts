import { z } from 'zod';
import { contactFields } from './academics.js';
import { normalizedEmailSchema } from './identity.js';

export const campusModules = ['transport', 'library', 'gallery', 'qr'] as const;
export const campusServices = ['transport', 'library'] as const;
export const campusModuleSchema = z.enum(campusModules);
export const campusServiceSchema = z.enum(campusServices);
export type CampusModule = z.infer<typeof campusModuleSchema>;
export type CampusService = z.infer<typeof campusServiceSchema>;
export type CampusAvailability = Record<CampusModule, boolean>;
export const campusModuleUpdateSchema = z.object({ enabled: z.boolean() }).strict();
export const campusServiceUpdateSchema = z.object({ active: z.boolean() }).strict();
export interface StudentServiceRow {
  id: string;
  displayName: string;
  username: string;
  services: Record<CampusService, boolean>;
}

const httpsUrl = z.string().url().max(500).refine((value) => {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  return url?.protocol === 'https:' && !url.username && !url.password;
}, 'Use an HTTPS URL without credentials');
export const instituteDirectorySchema = z.object({
  logo: z.union([httpsUrl, z.literal('')]),
  email: z.union([normalizedEmailSchema, z.literal('')]),
  phone: z.union([contactFields.mobile, z.literal('')]),
  address: z.string().trim().max(500),
  website: z.union([httpsUrl, z.literal('')]),
  helpAndSupport: z.string().trim().max(4_000),
  socialLinks: z.array(z.object({ label: z.string().trim().min(1).max(50), url: httpsUrl }).strict()).max(8),
}).strict();
export type InstituteDirectory = z.infer<typeof instituteDirectorySchema>;
export const emptyInstituteDirectory: InstituteDirectory = {
  logo: '', email: '', phone: '', address: '', website: '', helpAndSupport: '', socialLinks: [],
};

export const galleryImageTypes = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const galleryImageMaxBytes = 12 * 1024 * 1024;
export type GalleryImageType = (typeof galleryImageTypes)[number];
export const galleryAlbumSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1_000),
  published: z.boolean(),
}).strict();
export const galleryAlbumUpdateSchema = galleryAlbumSchema.extend({ revision: z.number().int().nonnegative() });
export const galleryUploadSchema = z.object({
  alt: z.string().trim().min(1).max(240),
  contentType: z.enum(galleryImageTypes),
  bytes: z.number().int().min(1).max(galleryImageMaxBytes),
}).strict();

export interface GalleryAlbum extends z.infer<typeof galleryAlbumUpdateSchema> { id: string }
export interface GalleryPhoto { id: string; alt: string }
export interface GalleryUploadForm { uploadId: string; url: string; fields: Record<string, string> }
