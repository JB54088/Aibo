// The handles are a sparse view of the full loop. Round each index separately
// so the closing interval isn't shorter than all the other intervals.
export function marginHandles(count: number) {
  const size = Math.min(36, count);
  return Array.from({ length: size }, (_, i) => Math.round(i * count / size));
}

/** Recalculate from the start of the drag so the shape is independent of pointer event rate. */
export function moveMargin(
  source: Float32Array,
  handles: number[],
  handle: number,
  position: [number, number, number],
  mode: 'point' | 'line',
) {
  return moveMarginAt(source, handles, handles[handle], position, mode);
}

// Line mode may start on a sample between two handles. Preserve the grab point.
export function moveMarginAt(
  source: Float32Array,
  handles: number[],
  center: number,
  position: [number, number, number],
  mode: 'point' | 'line',
) {
  const count = source.length / 3;
  const size = handles.length;
  if (size < 3 || !Number.isInteger(center) || center < 0 || center >= count ||
      !position.every(Number.isFinite)) return source;
  const handle = handles.indexOf(center);
  if (handle < 0 && mode === 'point') return source;
  const span = mode === 'point' ? 1 : Math.min(3, Math.floor((size - 1) / 2));
  const next = source.slice();
  for (const sign of [-1, 1]) {
    const stop = handles[(handle + sign * span + size) % size];
    const width = handle < 0 ? Math.round(count * span / size) :
      ((stop - center) * sign + count) % count;
    for (let k = 1; k < width; k++) {
      const idx = (center + sign * k + count) % count;
      const weight = (1 + Math.cos(Math.PI * k / width)) / 2;
      for (let j = 0; j < 3; j++) {
        next[3 * idx + j] += (position[j] - source[3 * center + j]) * weight;
      }
    }
  }
  next.set(position, center * 3);
  return next;
}

export type MarginHistory = { past: Float32Array[]; future: Float32Array[] };

/** Project the moving arc on the same scan used at commit. A slow worker
 * gets the latest pointer position, never a backlog of superseded moves. */
export class MarginStroke {
  readonly origin: Float32Array;
  private readonly project: (next: Float32Array) => Promise<Float32Array>;
  private readonly preview: (points: Float32Array) => void;
  private queued: Float32Array | null = null;
  private running: Promise<void> | null = null;
  private cancelled = false;
  private error: Error | null = null;
  private result: Float32Array;

  constructor(origin: Float32Array, project: (next: Float32Array) => Promise<Float32Array>,
              preview: (points: Float32Array) => void) {
    this.origin = this.result = origin;
    this.project = project;
    this.preview = preview;
  }

  update(next: Float32Array) {
    if (this.cancelled) return;
    this.queued = next;
    if (!this.running) this.running = this.drain();
  }

  private async drain() {
    while (this.queued) {
      const current = this.queued;
      this.queued = null;
      try {
        const points = await this.project(current);
        if (this.cancelled) return;
        this.error = null;
        this.result = points;
        this.preview(points);
      } catch (e) {
        this.error = e instanceof Error ? e : new Error(String(e));
      }
    }
    this.running = null;
  }

  cancel() {
    this.cancelled = true;
    this.queued = null;
  }

  async finish() {
    await this.running;
    if (this.cancelled) return this.origin;
    if (this.error) throw this.error;
    return this.result;
  }
}

export function rememberMargin(history: MarginHistory, points: Float32Array): MarginHistory {
  return { past: [...history.past.slice(-49), points], future: [] };
}

export function restoreMargin(history: MarginHistory, current: Float32Array, redo: boolean) {
  const { past, future } = history;
  const points = (redo ? future : past).at(-1);
  if (!points) return null;
  return {
    points,
    history: redo
      ? { past: [...past, current], future: future.slice(0, -1) }
      : { past: past.slice(0, -1), future: [...future, current] },
  };
}
