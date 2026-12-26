const { createAdminBillingEventsHandler } = require('../../../../../lib/server/adminBillingHttp');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createAdminBillingEventsHandler();
