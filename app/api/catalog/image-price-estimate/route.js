import { createImagePriceEstimateHandler } from '../../../../lib/server/imagePriceHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createImagePriceEstimateHandler();
