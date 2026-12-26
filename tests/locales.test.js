'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'lib/locales.js'), 'utf8');
const code = transformSync(source, { loader: 'js', format: 'cjs' }).code;
const loaded = { exports: {} };
vm.runInNewContext(`(function(require,module,exports){${code}\n})`, { Object })((id) => {
  if (id.endsWith('/messages/en/common.json')) return JSON.parse(fs.readFileSync(path.join(root, 'messages/en/common.json'), 'utf8'));
  if (id.endsWith('/messages/zh/common.json')) return JSON.parse(fs.readFileSync(path.join(root, 'messages/zh/common.json'), 'utf8'));
  return require(id);
}, loaded, loaded.exports);
const locales = loaded.exports;

test('Chinese is the default locale and English uses its own route prefix', () => {
  assert.equal(locales.DEFAULT_LOCALE, 'zh');
  assert.equal(locales.getLocaleFromPathname('/studio/image'), 'zh');
  assert.equal(locales.getLocaleFromPathname('/zh/studio/image'), 'zh');
  assert.equal(locales.getLocaleFromPathname('/zh'), 'zh');
  assert.equal(locales.getLocaleFromPathname('/en/studio/image'), 'en');
  assert.equal(locales.localizeStudioPath('zh', 'video'), '/studio/video');
  assert.equal(locales.localizeStudioPath('en', 'video'), '/en/studio/video');
  assert.equal(locales.getCommonCopy('zh').shell.language, '语言');
  assert.equal(locales.getCommonCopy('en').shell.language, 'Language');
});
