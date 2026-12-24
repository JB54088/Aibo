import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

for (const name of ['LICENSE-MIT', 'LICENSE-APACHE', 'NOTICE']) {
  const upstream = new URL(`../../backend/vendor/dentcraft/${name}`, import.meta.url);
  const deployed = new URL(`../dist/licenses/dentcraft/${name}.txt`, import.meta.url);
  assert.deepEqual(readFileSync(deployed), readFileSync(upstream), name);
}
console.log('PASS production bundle includes original DentCraft licenses and notice');
