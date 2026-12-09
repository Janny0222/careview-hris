import type { RouteTable } from '../../routes/route-binder.ts';
import { settingsController } from './settings.controller.ts';
import type { SettingsService } from './settings.service.ts';

/** Mounted at /api/v1/company. Permissions come from routeRegistry. */
export function companyRoutes(r: RouteTable, service: SettingsService): void {
  const c = settingsController(service);
  r.get('/', c.getCompany);
  r.put('/', c.updateCompany);
}

/** Mounted at /api/v1/settings. */
export function settingsRoutes(r: RouteTable, service: SettingsService): void {
  const c = settingsController(service);
  r.get('/', c.listSettings);
  r.put('/:key', c.updateSetting);
}
