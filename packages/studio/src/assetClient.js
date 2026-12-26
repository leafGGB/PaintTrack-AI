const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// 与服务端 `MAX_SOURCE_IMAGE_BYTES` 同一个口径（1.4 * 1024 * 1024）。
// 客户端这里只是早失败：真正的判定在服务端，按魔数来，不看扩展名与 Content-Type。
export const MAX_REFERENCE_IMAGE_BYTES = Math.floor(1.4 * 1024 * 1024);
const MAX_AUTO_COMPRESS_SOURCE_BYTES = 24 * 1024 * 1024;
const MAX_AUTO_COMPRESS_DIMENSION = 2048;
const ACCEPTED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const WEBP_ENCODINGS = [
  { quality: 0.92, scale: 1 },
  { quality: 0.86, scale: 1 },
  { quality: 0.8, scale: 1 },
  { quality: 0.74, scale: 1 },
  { quality: 0.68, scale: 1 },
  { quality: 0.62, scale: 0.9 },
  { quality: 0.56, scale: 0.8 },
  { quality: 0.5, scale: 0.7 },
  { quality: 0.44, scale: 0.6 },
  { quality: 0.38, scale: 0.5 },
];

const fail = (code, status, cause) => {
  const error = Object.assign(new Error(code), { code, status });
  if (cause) error.cause = cause;
  return error;
};

function canvasToWebpBlob(canvas, quality) {
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/webp', quality });
  }
  if (typeof canvas.toBlob === 'function') {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (!blob) reject(new Error('CANVAS_ENCODE_FAILED'));
        else resolve(blob);
      }, 'image/webp', quality);
    });
  }
  throw new Error('CANVAS_ENCODING_UNAVAILABLE');
}

async function compressReferenceImage(file, { signal } = {}) {
  if (file.size > MAX_AUTO_COMPRESS_SOURCE_BYTES) throw fail('ASSET_COMPRESSION_SOURCE_TOO_LARGE', 413);
  if (typeof globalThis.createImageBitmap !== 'function') throw fail('ASSET_COMPRESSION_UNAVAILABLE');

  let bitmap;
  try {
    bitmap = await globalThis.createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw fail('ASSET_COMPRESSION_FAILED', 0, error);
  }

  try {
    signal?.throwIfAborted();
    const sourceWidth = bitmap.width;
    const sourceHeight = bitmap.height;
    if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth < 1 || sourceHeight < 1) {
      throw fail('ASSET_COMPRESSION_FAILED');
    }
    const initialScale = Math.min(1, MAX_AUTO_COMPRESS_DIMENSION / Math.max(sourceWidth, sourceHeight));
    const canvas = typeof globalThis.OffscreenCanvas === 'function'
      ? new globalThis.OffscreenCanvas(Math.max(1, Math.round(sourceWidth * initialScale)), Math.max(1, Math.round(sourceHeight * initialScale)))
      : globalThis.document?.createElement?.('canvas');
    if (!canvas) throw fail('ASSET_COMPRESSION_UNAVAILABLE');

    const context = canvas.getContext('2d', { alpha: true });
    if (!context) throw fail('ASSET_COMPRESSION_UNAVAILABLE');

    for (const { quality, scale } of WEBP_ENCODINGS) {
      signal?.throwIfAborted();
      const width = Math.max(1, Math.round(sourceWidth * initialScale * scale));
      const height = Math.max(1, Math.round(sourceHeight * initialScale * scale));
      canvas.width = width;
      canvas.height = height;
      context.clearRect(0, 0, width, height);
      context.drawImage(bitmap, 0, 0, width, height);
      let blob;
      try {
        blob = await canvasToWebpBlob(canvas, quality);
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        throw fail('ASSET_COMPRESSION_FAILED', 0, error);
      }
      if (blob?.type !== 'image/webp') throw fail('ASSET_COMPRESSION_UNAVAILABLE');
      if (blob.size > 0 && blob.size <= MAX_REFERENCE_IMAGE_BYTES) {
        return new File([blob], 'reference.webp', { type: 'image/webp' });
      }
    }
    throw fail('ASSET_TOO_LARGE', 413);
  } catch (error) {
    if (error?.name === 'AbortError' || error?.code) throw error;
    throw fail('ASSET_COMPRESSION_FAILED', 0, error);
  } finally {
    bitmap.close?.();
  }
}

/**
 * 上传一张参考图，返回服务端归档后的 `assetId`。
 *
 * 原图在限制内时逐字节上传；超限时只在浏览器内转为 WebP，保留 alpha，
 * 不覆盖用户原文件。服务端仍按魔数和原有大小上限独立校验。
 */
export async function uploadAsset(file, {
  fetchImpl = globalThis.fetch,
  signal,
  compressImageImpl = compressReferenceImage,
} = {}) {
  if (!file || typeof file !== 'object' || typeof file.size !== 'number' || typeof file.arrayBuffer !== 'function') {
    throw fail('ASSET_FILE_REQUIRED');
  }
  if (typeof fetchImpl !== 'function') throw fail('ASSET_UPLOAD_UNAVAILABLE');
  if (file.size === 0) throw fail('ASSET_UPLOAD_EMPTY');
  // File.type 是客户端提供的，只用来挡住明显选错的类型；最终以服务端魔数判定为准。
  if (file.type && !ACCEPTED_TYPES.has(file.type)) throw fail('ASSET_TYPE_UNSUPPORTED', 415);

  signal?.throwIfAborted();
  if (file.size > MAX_AUTO_COMPRESS_SOURCE_BYTES) throw fail('ASSET_COMPRESSION_SOURCE_TOO_LARGE', 413);
  const uploadFile = file.size > MAX_REFERENCE_IMAGE_BYTES
    ? await compressImageImpl(file, { signal })
    : file;
  if (!uploadFile || typeof uploadFile.size !== 'number' || uploadFile.size <= 0) throw fail('ASSET_COMPRESSION_FAILED');
  if (uploadFile.size > MAX_REFERENCE_IMAGE_BYTES) throw fail('ASSET_TOO_LARGE', 413);
  if (uploadFile.type && !ACCEPTED_TYPES.has(uploadFile.type)) throw fail('ASSET_TYPE_UNSUPPORTED', 415);

  const form = new FormData();
  // 文件名不进库，但 multipart 需要一个；固定名字避免把用户本地路径带进请求。
  form.set('file', uploadFile, 'reference');
  signal?.throwIfAborted();

  let response;
  try {
    response = await fetchImpl('/api/assets', {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      signal,
      body: form,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw fail('ASSET_UPLOAD_UNAVAILABLE', 0, error);
  }
  signal?.throwIfAborted();

  let body = null;
  try { body = await response.json(); } catch { body = null; }

  if (!response.ok) {
    const code = body?.error?.code || body?.code;
    if (code === 'ASSET_TOO_LARGE') throw fail('ASSET_TOO_LARGE', response.status);
    if (code === 'ASSET_TYPE_UNSUPPORTED') throw fail('ASSET_TYPE_UNSUPPORTED', response.status);
    if (code === 'RATE_LIMITED') throw fail('RATE_LIMITED', response.status);
    if (code === 'ASSET_STORAGE_UNAVAILABLE') throw fail('ASSET_STORAGE_UNAVAILABLE', response.status);
    if (response.status === 401) throw fail('UNAUTHENTICATED', 401);
    if (response.status === 403) throw fail('FORBIDDEN', 403);
    throw fail(code || 'ASSET_UPLOAD_FAILED', response.status);
  }

  const { assetId, mimeType, sizeBytes, contentUrl } = body || {};
  if (typeof assetId !== 'string' || !UUID.test(assetId)
    || typeof mimeType !== 'string' || !ACCEPTED_TYPES.has(mimeType)
    || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0
    || contentUrl !== `/api/assets/${assetId}/content`) throw fail('INVALID_ASSET_UPLOAD_RESPONSE');

  return { assetId, mimeType, sizeBytes, contentUrl };
}

/**
 * 把上传失败翻成给人看的句子。故意不做「失败」两个字就完事：
 * 1.4 MB / 格式不支持 / 触发限流 的正确反应完全不同，用户得知道该改哪一处。
 */
export function describeUploadError(error, locale = 'zh') {
  const zh = {
    ASSET_TOO_LARGE: `图片压缩后仍超过 ${(MAX_REFERENCE_IMAGE_BYTES / 1024 / 1024).toFixed(1)} MB，请换一张更小的图片。`,
    ASSET_COMPRESSION_SOURCE_TOO_LARGE: '原图超过 24 MB，浏览器暂不处理这么大的文件，请先缩小图片。',
    ASSET_COMPRESSION_UNAVAILABLE: '当前浏览器不支持自动压缩参考图，请换一张较小的图片。',
    ASSET_COMPRESSION_FAILED: '参考图处理失败，请换一张图片或先缩小后重试。',
    ASSET_TYPE_UNSUPPORTED: '只支持 PNG、JPEG、WebP 三种格式。',
    ASSET_UPLOAD_EMPTY: '这个文件是空的。',
    ASSET_FILE_REQUIRED: '没有选中文件。',
    RATE_LIMITED: '上传太频繁了，请等一分钟再试。',
    UNAUTHENTICATED: '登录状态已失效，请重新登录。',
    FORBIDDEN: '当前账号不能上传。',
    ASSET_STORAGE_UNAVAILABLE: '服务端存储未就绪，暂时不能上传。',
    INVALID_ASSET_UPLOAD_RESPONSE: '服务端返回了无法识别的结果，请重试。',
  };
  const en = {
    ASSET_TOO_LARGE: `The compressed image is still larger than ${(MAX_REFERENCE_IMAGE_BYTES / 1024 / 1024).toFixed(1)} MB. Please choose a smaller image.`,
    ASSET_COMPRESSION_SOURCE_TOO_LARGE: 'The original image exceeds 24 MB and cannot be processed in this browser. Please resize it first.',
    ASSET_COMPRESSION_UNAVAILABLE: 'This browser cannot automatically compress the reference image. Please choose a smaller image.',
    ASSET_COMPRESSION_FAILED: 'The reference image could not be processed. Choose another image or resize it before retrying.',
    ASSET_TYPE_UNSUPPORTED: 'Only PNG, JPEG and WebP are supported.',
    ASSET_UPLOAD_EMPTY: 'That file is empty.',
    ASSET_FILE_REQUIRED: 'No file was selected.',
    RATE_LIMITED: 'Too many uploads. Please wait a minute.',
    UNAUTHENTICATED: 'Your session expired. Please sign in again.',
    FORBIDDEN: 'This account cannot upload.',
    ASSET_STORAGE_UNAVAILABLE: 'Server storage is not ready, uploads are unavailable.',
    INVALID_ASSET_UPLOAD_RESPONSE: 'The server returned an unexpected response. Please retry.',
  };
  const table = locale === 'zh' ? zh : en;
  return table[error?.code] || (locale === 'zh' ? '上传失败，请重试。' : 'Upload failed. Please retry.');
}
