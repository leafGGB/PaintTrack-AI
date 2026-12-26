'use strict';

// #170 真实单图试跑 preflight 命令行。
//
// 必须在仓库根目录执行：`npm run` 只读取当前目录的 package.json，
// 在 doc/ 或其它子目录里运行会报 ENOENT package.json。
//
// 用法（本机开发环境，仓库根目录）：
//   cd <repo>
//   export PAINTTRACK_TRIAL_CREDENTIAL_FILE="<绝对路径>/myvigna-image.credential"
//   NODE_ENV=development npm run trial:preflight -- --permit 2026-11-23-a --submissions 1 --queries 30 --downloads 1
//
// 恢复已付费作业时另加 `--resume-task <uuid>`，此时 `--submissions 0` 是合法形状
// （恢复按设计不产生新提交，只核销查询与下载）。
//
// 视频档复用同一个脚本，靠环境变量切档（与宿主侧 `resolveControlledProfile()` 同源）：
//   set PAINTTRACK_LOCAL_REAL_VIDEO=1
//   set PAINTTRACK_VIDEO_MODEL=<模型名>
//   set PAINTTRACK_VIDEO_DURATION_MS=5000
//   set PAINTTRACK_VIDEO_RESOLUTION=480p
//   set PAINTTRACK_VIDEO_ASPECT_RATIO=16:9
//   node scripts/trial-image-preflight.js --permit <id> --submissions 1 --queries 20 --downloads 0
// 视频的 `--downloads 0` 是如实形状：结果走需鉴权的 content 端点，在门禁里计 query。
//
// 只做检查，不建库、不提交任务、不访问上游。退出码 0 表示"可以，但还没发请求"。
// 这里不会打印凭据内容，只打印文件位置和字节数。

const path = require('node:path');
const { runTrialPreflight } = require('../lib/server/providers/trialPreflight');

function parseArgs(argv) {
    const options = {};
    for (let index = 0; index < argv.length; index += 1) {
        const token = argv[index];
        const next = argv[index + 1];
        if (token === '--permit') { options.permitId = next; index += 1; }
        else if (token === '--submissions') { options.approvedSubmissions = Number(next); index += 1; }
        else if (token === '--queries') { options.approvedQueries = Number(next); index += 1; }
        else if (token === '--downloads') { options.approvedDownloads = Number(next); index += 1; }
        else if (token === '--resume-task') { options.resumeTaskId = next.trim(); index += 1; }
        else throw new Error(`Unknown argument: ${token}`);
    }
    return options;
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    const report = await runTrialPreflight({
        environment: process.env,
        rootDirectory: path.resolve(__dirname, '..'),
        ...options,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.ok) process.exitCode = 2;
}

main().catch((error) => {
    process.stderr.write(`${error && error.code ? error.code : 'TRIAL_PREFLIGHT_FAILED'}\n`);
    process.exitCode = 1;
});
