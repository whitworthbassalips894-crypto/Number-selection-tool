import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('强制检查最新数据时网络失败不能伪装成缓存成功', async () => {
  const handlers = {};
  const cached = new Response('{"draws":[]}', { status: 200 });
  const context = {
    URL, Response, Promise,
    self: { location: { href: 'https://example.com/tool/sw.js', origin: 'https://example.com' }, addEventListener: (type, fn) => { handlers[type] = fn; } },
    caches: { open: async () => ({ match: async () => cached, put: async () => {} }) },
    fetch: async () => { throw new Error('offline'); }
  };
  vm.runInNewContext(fs.readFileSync('sw.js', 'utf8'), context);
  let response;
  handlers.fetch({ request: { method: 'GET', url: 'https://example.com/tool/data/draws.json?_r=1' }, respondWith: p => { response = p; } });
  assert.equal((await response).status, 503);
  handlers.fetch({ request: { method: 'GET', url: 'https://example.com/tool/data/draws.json' }, respondWith: p => { response = p; } });
  assert.equal((await response).status, 200);
});
