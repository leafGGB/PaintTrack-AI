const { createAdminModelToggleHandler } = require('../../../../../lib/server/adminModelToggleHttp');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = createAdminModelToggleHandler();
export const GET = handler;
export const POST = handler;
export const HEAD = handler;
export const OPTIONS = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
