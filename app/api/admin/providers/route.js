const { createAdminProvidersHandler } = require('../../../../lib/server/adminProvidersHttp');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = createAdminProvidersHandler();
export const GET = handler;
export const HEAD = handler;
export const OPTIONS = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
