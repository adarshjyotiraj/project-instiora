import { campusModules, type AuthUser, type CampusAvailability, type CampusModule, type CampusService } from '@instiora/shared';
import type { Types } from 'mongoose';
import { AppError } from '../errors.js';
import type { CampusModels } from './models.js';

export type CampusGate = (actor: AuthUser, module: CampusModule, service?: CampusService) => Promise<void>;

export function createCampusAccess({ campus, instituteId }: { campus: CampusModels; instituteId: Types.ObjectId }) {
  async function moduleEnabled(module: CampusModule) {
    return (await campus.InstituteModule.findOne({ instituteId, module }).lean())?.enabled !== false;
  }

  async function studentServiceActive(studentId: string | Types.ObjectId, service: CampusService) {
    return (await campus.StudentService.findOne({ instituteId, studentId, service }).lean())?.active === true;
  }

  const gate: CampusGate = async (actor, module, service) => {
    if (!await moduleEnabled(module)) throw new AppError(404, 'CAMPUS_MODULE_DISABLED', 'This module is unavailable.');
    if (actor.role === 'student' && service && !await studentServiceActive(actor.id, service)) {
      throw new AppError(403, 'SERVICE_INACTIVE', 'This service is inactive for your account.');
    }
  };

  return {
    moduleEnabled, studentServiceActive, gate,
    async availability(): Promise<CampusAvailability> {
      const disabled = new Set((await campus.InstituteModule.find({ instituteId, enabled: false }).lean()).map(({ module }) => module));
      return Object.fromEntries(campusModules.map((module) => [module, !disabled.has(module)])) as CampusAvailability;
    },
  };
}
