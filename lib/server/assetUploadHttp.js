'use strict';

/**
 * 参考图上传入口（`POST /api/assets`，#100）。
 *
 * 归档逻辑不在这里重写：插 pending 行 → 写对象 → 转 ready，连失败补偿都在
 * `assetArchive.archive()` 里。本模块只负责「HTTP 取字节 + 校验 + 交给归档」。
 *
 * 三个写死的点（每一条都有对应负例）：
 *  1. `ownerId` 只来自会话。请求体里就算塞 `ownerId` 也不读——这是整条链唯一的越权面，
 *     而且数据库层无法验证（列级授权不区分「写给自己」）。
 *  2. 类型判定只看魔数。`Content-Type` 与文件名都由客户端提供，改一个字就能绕过；
 *     魔数错了的话，Worker 后面把图喂给上游也会被拒，等于把错误推迟到花钱的那一步。
 *  3. 不接收 SVG。SVG 是脚本载体，为一个用不上的格式开口子不值得。
 *
 * 上传行**不登记保留期**（`expiresAt` 不传，落库为 NULL）：出图结果走 7 天保留，
 * 参考图在任务终态释放时写 1 小时「用后即删」。用户「传了但从没提交任务」的行若也挂
 * 7 天，会被保留期规则清掉——那类行应该由用户软删或未来的「未引用资产清理」处理。
 */

const { sql } = require('drizzle-orm');
const { getDatabase } = require('./db');
const { authPolicy, checkOrigin } = require('./authPolicy');
const { requireUser, requireAdminMfa } = require('./authorization');
const { RegistrationError } = require('./registration');
const { createErrorResponse, getRequestId, writeLog, emitAuditEvent } = require('./observability');
const { createAssetArchive } = require('./assetArchive');
const { createFileObjectStore } = require('./storage/fileObjectStore');
const { MAX_SOURCE_IMAGE_BYTES } = require('./tasks/taskInputAssets');

// 与提交侧同一个上限：上传放行到 2 MB 再让提交失败，只会让用户白等一次上传。
const MAX_UPLOAD_BYTES = MAX_SOURCE_IMAGE_BYTES;
// multipart 有边界与头字段开销，请求体必然略大于文件本身；只用来快速拒绝明显超限的请求。
const MAX_REQUEST_BYTES = MAX_UPLOAD_BYTES + 8 * 1024;
const RATE_LIMIT_PER_MINUTE = 20;
const RATE_LIMIT_BUCKET_PREFIX = 'asset-upload:';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

/**
 * 只认魔数，不看 `Content-Type`、不看扩展名。返回 null 表示不支持。
 */
function detectImageMime(bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
    if (bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
    if (bytes.subarray(0, 3).equals(JPEG_SIGNATURE)) return 'image/jpeg';
    // WebP 是 RIFF 容器：'RIFF' + 4 字节长度 + 'WEBP'
    if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
    return null;
}

/** 单用户 20 次/分钟。窗口与实现沿用 `auth_rate_limits` 的既有写法（见 passwordReset）。 */
async function applyUploadRateLimit(db, userId) {
    const bucket = `${RATE_LIMIT_BUCKET_PREFIX}${userId}`;
    const result = await db.execute(sql`
        INSERT INTO auth_rate_limits(bucket, window_start, hits) VALUES (${bucket}, clock_timestamp(), 1)
        ON CONFLICT (bucket) DO UPDATE SET
            hits = CASE WHEN auth_rate_limits.window_start <= clock_timestamp() - interval '1 minute'
                THEN 1 ELSE auth_rate_limits.hits + 1 END,
            window_start = CASE WHEN auth_rate_limits.window_start <= clock_timestamp() - interval '1 minute'
                THEN clock_timestamp() ELSE auth_rate_limits.window_start END
        WHERE auth_rate_limits.window_start <= clock_timestamp() - interval '1 minute' OR auth_rate_limits.hits < ${RATE_LIMIT_PER_MINUTE}
        RETURNING hits`);
    if (!result.rows.length) throw new RegistrationError('RATE_LIMITED', 429);
}

function createAssetUploadHandler({    database = getDatabase,
    environment = process.env,
    sink = console,
    objectStore = null,
    archiveFactory = createAssetArchive,
    // 测试缝：默认就是 requireUser。生产不传，等于没有旁路。
    authorize = (request, db) => requireUser(request, db),
} = {}) {
    // 存储根未配置时不必读请求体：直接 503，别把 1.4 MB 读进内存再发现写不进去。
    const resolvedStore = objectStore || (environment.PAINTTRACK_ASSET_STORAGE_ROOT
        ? createFileObjectStore({ rootDirectory: environment.PAINTTRACK_ASSET_STORAGE_ROOT })
        : null);

    return async (request) => {
        const requestId = getRequestId(request.headers.get('x-request-id'));
        const headers = { 'Cache-Control': 'no-store', Vary: 'Cookie', 'Referrer-Policy': 'no-referrer', 'x-request-id': requestId };
        let user;
        try {
            // 写操作必须同源：浏览器同源 POST 一定带 Origin，跨站伪造带不上。
            checkOrigin(request, authPolicy(environment), true);
            if (request.method !== 'POST') throw new RegistrationError('METHOD_NOT_ALLOWED', 405);
            const db = typeof database === 'function' ? database() : database;
            user = await authorize(request, db);
            // 与资产列表一致：管理员会话必须已过 MFA，不因为「只是上传」放宽。
            if (user.role === 'admin') requireAdminMfa(user);
            if (!resolvedStore) throw new RegistrationError('ASSET_STORAGE_UNAVAILABLE', 503);

            const declared = Number(request.headers.get('content-length'));
            if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) throw new RegistrationError('ASSET_TOO_LARGE', 413);

            // 限流放在读体之前：目的是保护内存与磁盘，不是「惩罚失败的请求」。
            await applyUploadRateLimit(db, user.id);

            let form;
            try {
                form = await request.formData();
            } catch {
                // 非 multipart、或边界损坏：都算请求形态不对，不回显解析器原文。
                throw new RegistrationError('ASSET_UPLOAD_INVALID', 400);
            }
            const file = form.get('file');
            if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function' || !Number.isFinite(file.size)) {
                throw new RegistrationError('ASSET_UPLOAD_INVALID', 400);
            }
            if (file.size === 0) throw new RegistrationError('ASSET_UPLOAD_INVALID', 400);
            // `Content-Length` 可以撒谎；先按 File.size 拦一次，读完再按真实字节拦一次。
            if (file.size > MAX_UPLOAD_BYTES) throw new RegistrationError('ASSET_TOO_LARGE', 413);

            const bytes = Buffer.from(await file.arrayBuffer());
            if (bytes.length === 0) throw new RegistrationError('ASSET_UPLOAD_INVALID', 400);
            if (bytes.length > MAX_UPLOAD_BYTES) throw new RegistrationError('ASSET_TOO_LARGE', 413);

            const mimeType = detectImageMime(bytes);
            if (!mimeType) throw new RegistrationError('ASSET_TYPE_UNSUPPORTED', 415);

            const archive = archiveFactory({ pool: db.$client, objectStore: resolvedStore });
            const asset = await archive.archive({
                ownerId: user.id,
                mediaType: 'image',
                mimeType,
                bytes,
                // metadata 只记上传来源，不放文件名——文件名由客户端提供，不进库就不用考虑注入与泄漏。
                metadata: { source: 'user_upload' },
                // 刻意不传 expiresAt：见文件头注释。
            });

            emitAuditEvent({ action: 'asset.upload', actorId: user.id, outcome: 'accepted', requestId }, sink);
            return Response.json({
                assetId: asset.assetId,
                mediaType: asset.mediaType,
                mimeType: asset.mimeType,
                sizeBytes: asset.sizeBytes,
                contentUrl: asset.resultUrl,
            }, { status: 201, headers });
        } catch (error) {
            const known = error instanceof RegistrationError;
            const code = known ? error.code : 'ASSET_STORAGE_UNAVAILABLE';
            const status = known ? error.status : 503;
            emitAuditEvent({ action: 'asset.upload', actorId: user?.id, outcome: 'rejected', requestId }, sink);
            writeLog(status >= 500 ? 'error' : 'warn', { service: 'assets', event: 'upload.rejected', errorCode: code, requestId }, sink);
            const response = createErrorResponse({ code, requestId });
            return Response.json(response.body, { status, headers: { ...response.headers, ...headers } });
        }
    };
}

module.exports = { createAssetUploadHandler, detectImageMime, MAX_UPLOAD_BYTES, MAX_REQUEST_BYTES, RATE_LIMIT_PER_MINUTE };
