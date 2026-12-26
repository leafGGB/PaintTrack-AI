const { createAdminTaskReviewHandler } = require('../../../../../lib/server/adminTaskReviewHttp');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = createAdminTaskReviewHandler();
