import assert from 'node:assert/strict';
import { MarginStroke, marginHandles, moveMargin, rememberMargin, restoreMargin } from '../src/features/margin-editor/margin.ts';

for (const n of [12, 72, 215, 222, 401]) {
  const handles = marginHandles(n);
  assert.equal(handles.length, Math.min(n, 36));
  const gaps = handles.map((v, i) => (handles[i + 1] ?? n) - v);
  assert(Math.max(...gaps) - Math.min(...gaps) <= 1);
  const source = new Float32Array(3 * n);
  const position = [0.1, -0.2, 0.3];
  for (const handle of [0, handles.length - 1]) {
    const point = moveMargin(source, handles, handle, position, 'point');
    const line = moveMargin(source, handles, handle, position, 'line');
    const center = 3 * handles[handle];
    assert.deepEqual(point.slice(center, center + 3), new Float32Array(position));
    assert.deepEqual(line.slice(center, center + 3), point.slice(center, center + 3));
    for (const sign of [-1, 1]) {
      const neighbor = 3 * handles[(handle + sign + handles.length) % handles.length];
      assert.equal(point[neighbor], 0);
      assert(line[neighbor] > 0 && line[neighbor] < line[center]);
    }
    assert(source.every(v => !v));
    let history = rememberMargin({past: [], future: []}, source);
    history = rememberMargin(history, point);
    const undo = restoreMargin(history, line, false);
    assert.deepEqual(undo.points, point);
    assert.deepEqual(restoreMargin(undo.history, point, false).points, source);
    assert.deepEqual(restoreMargin(undo.history, point, true).points, line);
    assert.equal(rememberMargin(undo.history, point).future.length, 0);
  }
}
console.log('PASS margin handles, wraparound, local and segment drag, undo/redo and branching');

const projected = [], previews = [];
const source = new Float32Array([1, 2, 3]);
const stroke = new MarginStroke(source, async points => {
  projected.push(points[0]);
  return points.map(v => v + 1);
}, result => previews.push(result[0]));
for (let i=0; i<40; i++) stroke.update(new Float32Array([i,2,3]));
assert.deepEqual(await stroke.finish(),new Float32Array([40,3,4]));
assert.deepEqual(projected,[0,39]);
assert.deepEqual(previews,[1,40]);
const cancelled = new MarginStroke(source, async points => points, () => previews.push(-1));
cancelled.update(new Float32Array([4,5,6]));
cancelled.cancel();
assert.equal(await cancelled.finish(),source);
assert(!previews.includes(-1));
const failure = new MarginStroke(source, async () => { throw Error('projection failed'); }, () => {});
failure.update(source);
await assert.rejects(failure.finish(),/projection failed/);
console.log('PASS latest pointer wins, cancel discards delayed results and failed projection is reported');
