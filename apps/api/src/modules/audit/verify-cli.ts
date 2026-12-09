import { sequelize } from '../../db/sequelize.ts';
import { auditService } from './audit.service.ts';

try {
  const result = await auditService.verifyChain();
  if (result.ok) {
    console.log(`audit chain OK (${result.count} entries)`);
  } else {
    console.error(`audit chain BROKEN at id ${result.brokenAtId}`);
    process.exitCode = 1;
  }
} finally {
  await sequelize.close();
}
