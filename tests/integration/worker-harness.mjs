import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
const dist = new URL('../../frontend/dist/assets/', import.meta.url);
const workers = readdirSync(dist).filter(name => /^worker-.*\.js$/.test(name));
assert.equal(workers.length, 1, 'Build the web app before testing');
// Supply the worker's browser globals in this standalone Node process.
let reply;
globalThis.self = {
  postMessage(value, transfer = []) { reply = structuredClone(value, {transfer}); },
};
globalThis.fetch = async url => {
  assert.equal(new URL(url).protocol, 'file:');
  assert(new URL(url).pathname.endsWith('.wasm'));
  return new Response(readFileSync(new URL(url)), { headers: { 'Content-Type': 'application/wasm' } });
};
await import(new URL(workers[0], dist));
let id = 0;
export const call = async (method, args = {}) => {
  await self.onmessage({data: {id: ++id, method, args}});
  assert.equal(reply.id, id);
  if (!reply.ok) throw Error(method + ' ' + reply.error);
  return reply.result;
};
