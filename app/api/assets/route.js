import { createAssetsHandler } from '../../../lib/server/assetsHttp';
import { createAssetUploadHandler } from '../../../lib/server/assetUploadHttp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = createAssetsHandler();
// 参考图上传（#100）：multipart 单文件，只收 png/jpeg/webp 魔数。
export const POST = createAssetUploadHandler();
