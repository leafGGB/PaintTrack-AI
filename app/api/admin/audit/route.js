const { createAdminAuditHandler } = require('../../../../lib/server/adminAuditHttp');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createAdminAuditHandler();
