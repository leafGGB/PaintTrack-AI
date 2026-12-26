const { createAdminAnalyticsHandler } = require('../../../../lib/server/adminAnalyticsHttp');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handle = createAdminAnalyticsHandler();
export const GET = handle;
export const HEAD = handle;
export const OPTIONS = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
