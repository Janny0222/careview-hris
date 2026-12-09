import {
  SETTING_VALUE_SCHEMAS,
  settingKeySchema,
  updateCompanySchema,
  updateSettingSchema,
} from '@careview/validation';
import type { Request, RequestHandler } from 'express';
import type { ZodType } from 'zod';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { SettingsService } from './settings.service.ts';

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function actorId(req: Request): string {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth.userId;
}

export function settingsController(service: SettingsService) {
  const getCompany: RequestHandler = async (_req, res) => {
    res.json({ company: await service.getCompany() });
  };

  const updateCompany: RequestHandler = async (req, res) => {
    const input = parseOrThrow(updateCompanySchema, req.body);
    res.json({ company: await service.updateCompany(actorId(req), input, meta(req)) });
  };

  const listSettings: RequestHandler = async (_req, res) => {
    res.json({ data: await service.listSettings() });
  };

  const updateSetting: RequestHandler = async (req, res) => {
    const key = parseOrThrow(settingKeySchema, req.params.key);
    const { value, version } = parseOrThrow(updateSettingSchema, req.body);
    const checked = parseOrThrow<unknown>(SETTING_VALUE_SCHEMAS[key] as ZodType, value);
    res.json({
      setting: await service.updateSetting(actorId(req), key, checked, version, meta(req)),
    });
  };

  return { getCompany, updateCompany, listSettings, updateSetting };
}
