'use strict';

// 本机受控试跑档的「参考图夹具」：在隔离库里写一条 ready 的 `assets` 行，并把字节写到
// 该行对应的对象存储键上。
//
// 为什么需要这个脚本：仓库**没有**资产上传的 HTTP 入口（`/api/assets` 只有 GET），而
// 图生图提交要求 `payload.imageAssetId` 指向一条「同 owner、status=ready、storage_key 非空」
// 的素材行。没有这一行，提交会在 `lockInputAssets` 处得到 `INPUT_ASSET_UNAVAILABLE`。
// 也就是说：这既是试跑的前置，也是一个真实产品缺口——目前只有归档会写对象，用户无法上传参考图。
//
// 边界（务必遵守）：
//   - 只接受本机受控档的一次性库名 `pt_local_auth_ci_<12 hex>`，不碰开发库与生产库；
//   - 只插一行素材、只写一个对象，不改任何角色授权、不动既有数据；
//   - 不打印库连接串，只打印库名与该行 ID。
//
// 用法（仓库根目录）：
//   LOCAL_DATABASE_ADMIN_URL=<管理连接> node scripts/seed-reference-image.js \
//     --database pt_local_auth_ci_xxxxxxxxxxxx \
//     --email controlled-image@example.test \
//     --storage-root <LOCAL_ASSET_STORAGE_ROOT 打印的绝对路径> \
//     [--image <现成 png/jpeg/webp 路径>] [--size 512]
//
// 省略 `--image` 时内部生成一张 <size>×<size> 的渐变 PNG（彩色、有纹理，避免纯色图被
// 上游当成异常输入）。输出 JSON：{ assetId, ownerId, storageKey, sizeBytes, mimeType }。

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { createHash, randomUUID } = require('node:crypto');
const { Client } = require('pg');

const MAX_SOURCE_IMAGE_BYTES = Math.floor(1.4 * 1024 * 1024);
const DATABASE_PATTERN = /^pt_local_auth_ci_[0-9a-f]{12}$/;
const MIME_BY_EXTENSION = Object.freeze({
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
});

function parseArgs(argv) {
    const options = {};
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index];
        const value = argv[index + 1];
        if (token === '--database') { options.database = value; index += 1; }
        else if (token === '--email') { options.email = value; index += 1; }
        else if (token === '--storage-root') { options.storageRoot = value; index += 1; }
        else if (token === '--image') { options.image = value; index += 1; }
        else if (token === '--size') { options.size = Number(value); index += 1; }
        else throw new Error(`Unknown argument: ${token}`);
    }
    return options;
}

function crc32(buffer) {
    let crc = 0xFFFFFFFF;
    for (const byte of buffer) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit += 1) {
            crc = crc & 1 ? (crc >>> 1) ^ 0xEDB88320 : crc >>> 1;
        }
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([length, body, crc]);
}

// 生成带斜向渐变与网格纹理的 RGB PNG：纯色图容易被上游当作占位图，纹理能顺带暴露
// 「参考图到底有没有被真的读进去」——结果图里若连网格走向都不变，说明参考图没生效。
function createGradientPng(size) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header[8] = 8;   // bit depth
    header[9] = 2;   // color type: truecolor
    const raw = Buffer.alloc((size * 3 + 1) * size);
    let offset = 0;
    for (let y = 0; y < size; y += 1) {
        raw[offset] = 0; // filter: none
        offset += 1;
        for (let x = 0; x < size; x += 1) {
            const grid = (Math.floor(x / 32) + Math.floor(y / 32)) % 2 === 0 ? 26 : 0;
            raw[offset] = Math.min(255, Math.round((x / (size - 1)) * 210) + grid);
            raw[offset + 1] = Math.min(255, Math.round((y / (size - 1)) * 190) + grid);
            raw[offset + 2] = Math.min(255, 90 + grid);
            offset += 3;
        }
    }
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        pngChunk('IHDR', header),
        pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function databaseUrlFor(adminUrl, database) {
    const url = new URL(adminUrl);
    url.pathname = `/${database}`;
    return url.href;
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const adminUrl = process.env.LOCAL_DATABASE_ADMIN_URL;
    if (typeof adminUrl !== 'string' || adminUrl.trim() === '') throw new Error('LOCAL_DATABASE_ADMIN_URL_REQUIRED');
    if (typeof options.database !== 'string' || !DATABASE_PATTERN.test(options.database)) {
        throw new Error('SEED_DATABASE_NOT_CONTROLLED_TRIAL');
    }
    if (typeof options.email !== 'string' || !options.email.includes('@')) throw new Error('SEED_EMAIL_REQUIRED');
    if (typeof options.storageRoot !== 'string' || !path.isAbsolute(options.storageRoot)) {
        throw new Error('SEED_STORAGE_ROOT_REQUIRED');
    }

    let bytes;
    let mimeType;
    if (typeof options.image === 'string' && options.image !== '') {
        const extension = path.extname(options.image).toLowerCase();
        mimeType = MIME_BY_EXTENSION[extension];
        if (!mimeType) throw new Error('SEED_IMAGE_TYPE_UNSUPPORTED');
        bytes = fs.readFileSync(options.image);
    } else {
        const size = Number.isSafeInteger(options.size) && options.size >= 256 && options.size <= 2048 ? options.size : 512;
        mimeType = 'image/png';
        bytes = createGradientPng(size);
    }
    if (bytes.byteLength === 0) throw new Error('SEED_IMAGE_EMPTY');
    // 上游建议单张 ≤1.4 MB；提交侧与 Worker 侧都会拦，这里提前拦是为了不写一条注定失败的行。
    if (bytes.byteLength > MAX_SOURCE_IMAGE_BYTES) throw new Error('SEED_IMAGE_TOO_LARGE');

    const client = new Client({ connectionString: databaseUrlFor(adminUrl, options.database) });
    await client.connect();
    try {
        const owner = await client.query('SELECT id FROM users WHERE email = $1', [options.email]);
        if (owner.rowCount !== 1) throw new Error('SEED_OWNER_NOT_FOUND');
        const ownerId = String(owner.rows[0].id).toLowerCase();

        const checksum = createHash('sha256').update(bytes).digest('hex');
        // 同一张图重复播种时复用同一行：试跑要可重复，但不想每跑一次就多一条孤儿素材。
        const existing = await client.query(
            `SELECT id, storage_key FROM assets
              WHERE owner_id = $1 AND media_type = 'image' AND status = 'ready'
                AND deleted_at IS NULL AND checksum_sha256 = $2
              ORDER BY created_at LIMIT 1`,
            [ownerId, checksum],
        );
        if (existing.rowCount === 1) {
            process.stdout.write(`${JSON.stringify({
                assetId: String(existing.rows[0].id).toLowerCase(),
                ownerId,
                storageKey: existing.rows[0].storage_key,
                sizeBytes: bytes.byteLength,
                mimeType,
                reused: true,
            })}\n`);
            return;
        }

        const assetId = randomUUID();
        // 键只能由 (owner_id, id) 推导：孤儿回收与归档都按这条约定找对象。
        const storageKey = `users/${ownerId}/assets/${assetId}`;
        const target = path.join(options.storageRoot, storageKey);
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        fs.writeFileSync(target, bytes, { mode: 0o600 });
        await client.query(
            `INSERT INTO assets (id, owner_id, media_type, mime_type, size_bytes, storage_key, status, checksum_sha256)
             VALUES ($1::uuid, $2::uuid, 'image', $3, $4, $5, 'ready', $6)`,
            [assetId, ownerId, mimeType, bytes.byteLength, storageKey, checksum],
        );
        process.stdout.write(`${JSON.stringify({
            assetId, ownerId, storageKey, sizeBytes: bytes.byteLength, mimeType, reused: false,
        })}\n`);
    } finally {
        await client.end().catch(() => {});
    }
}

main().catch((error) => {
    process.stderr.write(`${error && error.message ? error.message : 'SEED_REFERENCE_IMAGE_FAILED'}\n`);
    process.exitCode = 1;
});
