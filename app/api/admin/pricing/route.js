const { createAdminPricingHandler } = require('../../../../lib/server/adminPricingHttp');

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = createAdminPricingHandler();
export const GET = handler;
export const HEAD = handler;
export const OPTIONS = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
