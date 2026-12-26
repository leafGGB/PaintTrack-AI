const { createAdminTasksHandler } = require('../../../../lib/server/adminTasksHttp');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createAdminTasksHandler();
