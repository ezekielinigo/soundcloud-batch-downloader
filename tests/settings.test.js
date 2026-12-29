const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '..', 'settings.js'), 'utf8');

test('shared settings preserve saved values and validate defaults', async () => {
  const context = { fetch: async () => ({ ok: true, json: async () => ({ gateEmail: 'local@example.test' }) }) };
  vm.runInNewContext(source, context);
  const api = context.ExtensionSettings;
  const browser = { runtime: { getURL: (value) => value }, storage: { local: { get: async () => ({ settings: { gateEmail: 'saved@example.test', gateComment: '', tabTimeout: -1 } }) } } };
  const saved = await api.readSettings(browser);
  assert.equal(saved.gateEmail, 'saved@example.test');
  assert.equal(saved.gateComment, '');
  assert.equal(saved.tabTimeout, 30000);
  assert.equal(api.DEFAULT_GATE_NAME, 'batman');
  assert.equal(api.DEFAULT_GATE_EMAIL, 'batman@gmail.com');
  assert.equal(api.DEFAULT_GATE_COMMENT, 'heart!');
  browser.storage.local.get = async () => ({});
  assert.equal((await api.readSettings(browser)).gateEmail, 'local@example.test');
});
