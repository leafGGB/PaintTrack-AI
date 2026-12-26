const { createAdminProviderCallsHandler } = require('../../../../../lib/server/adminProviderCallsHttp');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createAdminProviderCallsHandler();
