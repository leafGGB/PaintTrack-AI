'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { resolveWorkerProviderWithSecrets: resolve } = require('../lib/server/providers/providerRegistry');

const secret = 'synthetic-video-registry-token';
const videoBinding = () => ({
    providerInstanceId: 'synthetic-video-instance',
    credentialRef: 'synthetic-video-ref',
    credentialVersion: 1,
    adapterType: 'myvigna-video',
    baseUrl: 'https://provider.example.test/v1',
    upstreamModel: 'video-synthetic',
    video: { size: '480p', aspectRatio: '16:9', minSeconds: 5, maxSeconds: 5 },
});
const secretResolver = async () => secret;
const errorCode = (code) => (error) => {
    assert.equal(error.code, code);
    assert.ok(!error.stack.includes(secret));
    return true;
};

test('视频绑定需要 video 参数并原样交给视频适配器', async () => {
    const descriptor = videoBinding();
    let received;
    const provider = await resolve({
        descriptor,
        approvedBindings: [videoBinding()],
        secretResolver,
        videoAdapterFactory: (configuration) => {
            received = configuration;
            return { name: 'myvigna-video' };
        },
    });
    assert.equal(provider.name, 'myvigna-video');
    assert.deepEqual(received.video, descriptor.video);
    assert.equal(received.credential, secret);
    assert.equal(received.upstreamModel, descriptor.upstreamModel);
});

test('视频下载预算只按白名单透传，不能顺带改写绑定字段', async () => {
    let received;
    const factory = (configuration) => { received = configuration; return { name: 'myvigna-video' }; };

    await resolve({
        descriptor: videoBinding(),
        approvedBindings: [videoBinding()],
        secretResolver,
        videoAdapterFactory: factory,
        videoAdapterOptions: { contentTimeoutMs: 170000, baseUrl: 'https://evil.example.test', credential: 'leak' },
    });
    assert.equal(received.contentTimeoutMs, 170000);
    // 其余字段必须仍然来自可信绑定与 secretResolver，额外键一律丢弃。
    assert.equal(received.baseUrl, videoBinding().baseUrl);
    assert.equal(received.credential, secret);
});

test('视频绑定缺 video 或 video 形态非法一律拒绝', async () => {
    const cases = [
        (value) => { delete value.video; },
        (value) => { value.video = null; },
        (value) => { value.video = { ...value.video, extra: 1 }; },
        (value) => { value.video = { ...value.video, size: '   ' }; },
        (value) => { value.video = { ...value.video, aspectRatio: '' }; },
        (value) => { value.video = { ...value.video, minSeconds: 0 }; },
        (value) => { value.video = { ...value.video, maxSeconds: 4 }; },
        (value) => { value.video = { ...value.video, minSeconds: 5.5 }; },
    ];
    for (const mutate of cases) {
        const descriptor = videoBinding();
        mutate(descriptor);
        await assert.rejects(resolve({ descriptor, approvedBindings: [descriptor], secretResolver }),
            errorCode('PROVIDER_CONFIG_INVALID'));
    }
});

test('视频参数被改动即视为不同绑定', async () => {
    const approved = videoBinding();
    const descriptor = videoBinding();
    descriptor.video = { ...descriptor.video, size: '768p' };
    await assert.rejects(resolve({ descriptor, approvedBindings: [approved], secretResolver }),
        errorCode('PROVIDER_BINDING_DENIED'));
});

test('图片绑定不接受 video 字段，视频绑定不接受缺失的 video', async () => {
    const imageWithVideo = { ...videoBinding(), adapterType: 'myvigna-image' };
    await assert.rejects(resolve({ descriptor: imageWithVideo, approvedBindings: [imageWithVideo], secretResolver }),
        errorCode('PROVIDER_CONFIG_INVALID'));
    // 未知 adapterType 也不能借字段形状蒙混过关。
    const unknown = { ...videoBinding(), adapterType: 'other-video' };
    await assert.rejects(resolve({ descriptor: unknown, approvedBindings: [unknown], secretResolver }),
        errorCode('PROVIDER_CONFIG_INVALID'));
});
