const { createAdminSettingsHandler } = require('../../../../lib/server/adminSettingsHttp');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createAdminSettingsHandler();
