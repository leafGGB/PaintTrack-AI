'use strict';

// #170 本机真实单图试跑的凭据来源。
//
// 只做三件事：定位一个本机文件、读一次、按引用校验后交给可信宿主。
// 不做的事（故意的）：
// - 不从任务、HTTP 请求、命令行参数或环境变量里直接取密钥明文；
// - 不把密钥写日志、写数据库、写回文件或塞进错误对象；
// - 不允许凭据文件出现在仓库目录树内。
//
// 最后一条是硬边界，不是"靠 .gitignore 兜着"：.gitignore 挡不住 `git add -f`、
// 打包、备份或误操作。默认位置是仓库外的用户目录
// （<home>/.painttrack/trial/myvigna-image.credential），也可用
// PAINTTRACK_TRIAL_CREDENTIAL_FILE 指向任意绝对路径——但同样必须在仓库之外。

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CREDENTIAL_FILE_ENV = 'PAINTTRACK_TRIAL_CREDENTIAL_FILE';
const DEFAULT_CREDENTIAL_DIRECTORY = path.join('.painttrack', 'trial');
const DEFAULT_CREDENTIAL_NAME = 'myvigna-image.credential';
const MAX_CREDENTIAL_BYTES = 4096;
// MyVigna 用 `Authorization: Bearer <token>`；适配器本身也拒绝含空白的凭据，
// 这里提前用同一规则拒绝，免得把错误推迟到构造适配器时才暴露。
const CREDENTIAL_PATTERN = /^[\x21-\x7e]{8,4096}$/;
const PLACEHOLDER_PATTERN = /^(YOUR|REPLACE|CHANGEME|EXAMPLE|TEST)_|<[^>]*>/i;

class TrialCredentialError extends Error {
    constructor(code, message) {
        super(message);
        this.name = 'TrialCredentialError';
        this.code = code;
    }
}

const fail = (code, message) => new TrialCredentialError(code, message);

function defaultCredentialPath({ homeDirectory = os.homedir() } = {}) {
    if (typeof homeDirectory !== 'string' || !path.isAbsolute(homeDirectory)) {
        throw fail('TRIAL_CREDENTIAL_CONFIG_INVALID', 'homeDirectory must be an absolute path');
    }
    return path.join(homeDirectory, DEFAULT_CREDENTIAL_DIRECTORY, DEFAULT_CREDENTIAL_NAME);
}

// child 是否位于 parent 之内（同路径也算"在内"，按调用方语义处理）。
function isInside(parent, child) {
    const relative = path.relative(parent, child);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function resolveCredentialPath({ environment = process.env, rootDirectory, homeDirectory } = {}) {
    if (typeof rootDirectory !== 'string' || !path.isAbsolute(rootDirectory)) {
        throw fail('TRIAL_CREDENTIAL_CONFIG_INVALID', 'rootDirectory must be an absolute path');
    }
    const configured = environment[CREDENTIAL_FILE_ENV];
    const target = configured === undefined || configured === ''
        ? defaultCredentialPath({ homeDirectory })
        : configured;
    if (typeof target !== 'string' || !path.isAbsolute(target)) {
        throw fail('TRIAL_CREDENTIAL_CONFIG_INVALID', `${CREDENTIAL_FILE_ENV} must be an absolute path`);
    }
    const absolute = path.resolve(target);
    // 仓库内的 .env / .env.* 一律拒绝：启动器也会拒绝这些文件，
    // 一旦把密钥放进去，既容易被提交，也和 Next 的环境加载语义纠缠不清。
    if (path.basename(absolute).startsWith('.env')) {
        throw fail('TRIAL_CREDENTIAL_PATH_REJECTED', 'Credential must not live in a .env file');
    }
    // 仓库目录树内一律拒绝，无论是否被 .gitignore 覆盖。
    // 这条规则比"记得忽略"更可靠：密钥在物理上就不在可提交范围里。
    if (isInside(path.resolve(rootDirectory), absolute)) {
        throw fail(
            'TRIAL_CREDENTIAL_PATH_REJECTED',
            'Credential must live outside the repository directory',
        );
    }
    return absolute;
}

function readCredentialFile(filePath, { platform = process.platform, statSync = fs.statSync } = {}) {
    let stat;
    try {
        stat = statSync(filePath);
    } catch (error) {
        if (error.code === 'ENOENT') {
            throw fail('SECRET_NOT_FOUND', 'Trial credential file does not exist');
        }
        throw fail('SECRET_ACCESS_DENIED', 'Trial credential file could not be read');
    }
    if (!stat.isFile()) throw fail('SECRET_ACCESS_DENIED', 'Trial credential path is not a regular file');
    // 只读一次；超过上限直接拒绝，避免误指向一个巨大文件时把整个文件读进内存。
    if (stat.size > MAX_CREDENTIAL_BYTES) {
        throw fail('SECRET_INVALID', 'Trial credential file is larger than the allowed size');
    }
    // POSIX 上要求只有属主可读写；Windows 的 mode 位没有意义，跳过。
    if (platform !== 'win32' && (stat.mode & 0o077) !== 0) {
        throw fail('SECRET_ACCESS_DENIED', 'Trial credential file must not be readable by group or others');
    }
    let raw;
    try {
        raw = fs.readFileSync(filePath, 'utf8');
    } catch {
        throw fail('SECRET_ACCESS_DENIED', 'Trial credential file could not be read');
    }
    // 允许一个结尾换行，方便用编辑器保存；其余空白一律拒绝。
    const value = raw.replace(/\r?\n$/, '');
    if (value !== raw && /\r?\n/.test(value)) {
        throw fail('SECRET_INVALID', 'Trial credential file must contain a single line');
    }
    if (!CREDENTIAL_PATTERN.test(value)) {
        throw fail('SECRET_INVALID', 'Trial credential must be a single printable token without whitespace');
    }
    if (PLACEHOLDER_PATTERN.test(value)) {
        throw fail('SECRET_INVALID', 'Trial credential still looks like a placeholder value');
    }
    return value;
}

// 凭据只在 resolve 时读一次，之后仅存在于这个闭包里；
// 引用（实例/名称/版本）必须与宿主预先批准的绑定完全一致。
function createLocalTrialCredentialSource({ environment = process.env, rootDirectory, homeDirectory,
    expectedReference, statSync, platform } = {}) {
    if (!expectedReference || typeof expectedReference !== 'object') {
        throw fail('TRIAL_CREDENTIAL_CONFIG_INVALID', 'expectedReference is required');
    }
    const { providerInstanceId, credentialRef, credentialVersion } = expectedReference;
    if (typeof providerInstanceId !== 'string' || typeof credentialRef !== 'string'
        || !Number.isSafeInteger(credentialVersion) || credentialVersion <= 0) {
        throw fail('TRIAL_CREDENTIAL_CONFIG_INVALID', 'expectedReference is invalid');
    }
    const filePath = resolveCredentialPath({ environment, rootDirectory, homeDirectory });
    let cached;
    let resolved = false;

    async function secretResolver(reference) {
        if (!reference || typeof reference !== 'object'
            || reference.providerInstanceId !== providerInstanceId
            || reference.credentialRef !== credentialRef
            || reference.credentialVersion !== credentialVersion) {
            throw fail('SECRET_ACCESS_DENIED', 'Credential reference is not approved for this trial');
        }
        if (!resolved) {
            cached = readCredentialFile(filePath, { statSync, platform });
            resolved = true;
        }
        return cached;
    }

    // 只回报"有没有、多大"，不回显任何内容；供 preflight 与日志使用。
    function describe() {
        try {
            const stat = (statSync || fs.statSync)(filePath);
            return Object.freeze({ source: 'file', path: filePath, present: true, bytes: stat.size });
        } catch (error) {
            if (error.code === 'ENOENT') return Object.freeze({ source: 'file', path: filePath, present: false, bytes: 0 });
            return Object.freeze({ source: 'file', path: filePath, present: false, bytes: 0, unreadable: true });
        }
    }

    return Object.freeze({
        filePath,
        describe,
        secretResolver,
        reference: Object.freeze({ providerInstanceId, credentialRef, credentialVersion }),
    });
}

module.exports = {
    CREDENTIAL_FILE_ENV,
    DEFAULT_CREDENTIAL_DIRECTORY,
    DEFAULT_CREDENTIAL_NAME,
    MAX_CREDENTIAL_BYTES,
    TrialCredentialError,
    createLocalTrialCredentialSource,
    defaultCredentialPath,
    readCredentialFile,
    resolveCredentialPath,
};
