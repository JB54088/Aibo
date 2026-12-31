import { Box3, BufferGeometry, Ray, Vector3 } from 'three';

type Segment = { a: Vector3; b: Vector3 };
type Block = { bounds: Box3; start: number; end: number; material: number };
const BLOCK_CORNERS = 96 * 3;

// The working tooth and the arch already use a common model coordinate system.
// Cull batches before testing individual triangles on each mouse move.
export class MarginSurface {
  readonly positions;
  readonly indices;
  private readonly blocks: Block[] = [];
  private readonly expanded = new Set<number>();
  private readonly groups;
  private positionVersion;
  private readonly indexVersion;
  private group = 0;
  private offset = 0;

  constructor(geometry: BufferGeometry, deferred = false) {
    this.positions = geometry.getAttribute('position');
    if (!geometry.index) throw Error('边缘线编辑需要带索引的牙面');
    this.indices = geometry.index;
    this.positionVersion = 'data' in this.positions ? this.positions.data.version : this.positions.version;
    this.indexVersion = this.indices.version;
    this.groups = geometry.groups.length ? geometry.groups.map(g => ({ ...g })) :
      [{ start: 0, count: this.indices.count, materialIndex: 0 }];
    if (!deferred) this.buildNext();
  }

  matches(geometry: BufferGeometry) {
    const pos = geometry.getAttribute('position');
    if (pos !== this.positions || this.indices !== geometry.index ||
        ('data' in pos ? pos.data.version : pos.version) !== this.positionVersion ||
        this.indices.version !== this.indexVersion) return false;
    const groups = geometry.groups;
    if (!groups.length) return this.groups.length === 1 && this.groups[0].start === 0 &&
      this.groups[0].count === this.indices.count && this.groups[0].materialIndex === 0;
    return this.groups.length === groups.length && groups.every((g, i) =>
      g.start === this.groups[i].start && g.count === this.groups[i].count &&
      g.materialIndex === this.groups[i].materialIndex);
  }

  get ready() { return this.group === this.groups.length; }

  // Only fully built surfaces may answer queries. An actual edit can finish a
  // partially prepared index synchronously instead of missing a triangle.
  buildNext(limit = Infinity) {
    if (this.ready) return true;
    const p = new Vector3();
    while (!this.ready) {
      const group = this.groups[this.group];
      while (this.offset < group.count) {
        if (limit-- <= 0) return false;
        const start = group.start + this.offset;
        const end = Math.min(start + BLOCK_CORNERS, group.start + group.count);
        const bounds = new Box3();
        for (let i = start; i < end; i++) {
          bounds.expandByPoint(p.fromBufferAttribute(this.positions, this.indices.getX(i)));
        }
        this.blocks.push({ bounds, start, end, material: group.materialIndex ?? 0 });
        this.offset += BLOCK_CORNERS;
      }
      this.group++;
      this.offset = 0;
    }
    return true;
  }

  // Refit only a complete, ungrouped crown with exactly one position update.
  // Scans, topology changes and stale indices retain normal cache invalidation.
  refitCrown(geometry: BufferGeometry, moved: number[], adjacency: {
    incidentCorners(vertex: number, visit: (corner: number) => void): void;
  }, streaming = false) {
    if (!this.ready || geometry.groups.length || this.groups.length !== 1 ||
        this.groups[0].start !== 0 || this.groups[0].count !== this.indices.count ||
        geometry.index !== this.indices || this.indices.version !== this.indexVersion ||
        geometry.getAttribute('position') !== this.positions || 'data' in this.positions ||
        this.positions.version !== this.positionVersion + 1 || !moved.length) return;
    // Moving a corner can only extend its old triangle bounds. Keep a
    // conservative envelope while dragging; rays still test live triangles.
    // This avoids rescanning up to 288 positions per block at every sample.
    const point = new Vector3();
    const mark = (corner: number) => {
      const id = Math.floor(corner / BLOCK_CORNERS);
      this.expanded.add(id);
      if (streaming) this.blocks[id].bounds.expandByPoint(point);
    };
    for (const i of moved) {
      if (streaming) point.fromBufferAttribute(this.positions, i);
      adjacency.incidentCorners(i, mark);
    }
    this.positionVersion = this.positions.version;
    if (!streaming) this.finishStroke();
  }

  finishStroke() {
    if (!this.expanded.size) return;
    const p = new Vector3();
    for (const id of this.expanded) {
      const {start, end, bounds} = this.blocks[id];
      bounds.makeEmpty();
      for (let j=start; j<end; j++) {
        bounds.expandByPoint(p.fromBufferAttribute(this.positions, this.indices.getX(j)));
      }
    }
    this.expanded.clear();
  }

  hit(ray: Ray, visible?: (material: number) => boolean, maxDistance = Infinity, doubleSided = false) {
    const closest = new Vector3();
    let found = false;
    let distance = maxDistance ** 2;
    this.visitHits(ray, point => {
      const d = ray.origin.distanceToSquared(point);
      if (d < distance) {
        closest.copy(point);
        found = true;
        distance = d;
      }
      return false;
    }, visible, doubleSided);
    return found ? closest : null;
  }

  /** Respect the rendered surface side. The point is reused. Return true to stop at a blocker. */
  visitHits(ray: Ray, visit: (point: Vector3, offset: number, material: number) => boolean,
            visible?: (material: number) => boolean, doubleSided = false) {
    this.buildNext();
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), intersection = new Vector3();
    for (const block of this.blocks) {
      if ((visible && !visible(block.material)) || !ray.intersectsBox(block.bounds)) continue;
      for (let i = block.start; i < block.end; i += 3) {
        a.fromBufferAttribute(this.positions, this.indices.getX(i));
        b.fromBufferAttribute(this.positions, this.indices.getX(i+1));
        c.fromBufferAttribute(this.positions, this.indices.getX(i+2));
        if (ray.intersectTriangle(a, b, c, !doubleSided, intersection) && visit(intersection, i, block.material)) return;
      }
    }
  }

  // Intersect the actual triangles, then follow just the connected surface
  // through the picked location. A nearby wall across a gap is a separate curve.
  section(hit: Vector3, normal: Vector3, radius: number) {
    this.buildNext();
    const segments: Segment[] = [];
    const vertices = [new Vector3(), new Vector3(), new Vector3()];
    const distances = [0, 0, 0];
    const range = new Box3().setFromCenterAndSize(hit, new Vector3().setScalar(2 * radius));
    const planeOffset = hit.dot(normal);
    for (const block of this.blocks) {
      if (!range.intersectsBox(block.bounds)) continue;
      for (let i = block.start; i < block.end; i += 3) {
        for (let k = 0; k < 3; k++) {
          const v = vertices[k].fromBufferAttribute(this.positions, this.indices.getX(i+k));
          distances[k] = v.dot(normal) - planeOffset;
        }
        if ((distances[0] < 0) === (distances[1] < 0) &&
            (distances[0] < 0) === (distances[2] < 0)) continue;
        let a: Vector3 | null = null;
        for (let k = 0; k < 3; k++) {
          const j = (k + 1) % 3;
          if ((distances[k] < 0) === (distances[j] < 0)) continue;
          const p = vertices[k].clone().lerp(vertices[j], distances[k] / (distances[k] - distances[j]));
          if (!a) a = p;
          else if (p.distanceToSquared(a) > 1e-16) segments.push({a, b: p});
        }
      }
    }
    return connectedSection(segments, hit, radius);
  }
}

const surfaces = new WeakMap<BufferGeometry, MarginSurface>();

export function cachedSurface(geometry: BufferGeometry) {
  const cached = surfaces.get(geometry);
  return cached?.ready && cached.matches(geometry) ? cached : undefined;
}

function surfaceFor(geometry: BufferGeometry) {
  let surface = surfaces.get(geometry);
  if (!surface?.matches(geometry)) {
    surface = new MarginSurface(geometry, true);
    surfaces.set(geometry, surface);
  }
  return surface;
}

export function getSurface(geometry: BufferGeometry) {
  const surface = surfaceFor(geometry);
  surface.buildNext();
  return surface;
}

/** Slice index construction into idle periods. A replaced mesh cancels its own work. */
export function prepareSurface(geometry: BufferGeometry, onReady?: () => void) {
  if (!geometry.index || cachedSurface(geometry)) return () => {};
  const idle = typeof requestIdleCallback === 'function';
  let id: number;
  function schedule() {
    id = idle ? requestIdleCallback(step, { timeout: 80 }) : requestAnimationFrame(() => step());
  }
  function step(deadline?: IdleDeadline) {
    const surface = surfaceFor(geometry);
    const until = performance.now() + (deadline ? Math.min(3, deadline.timeRemaining()) : 1);
    do {
      if (surface.buildNext(32)) {
        onReady?.();
        return;
      }
    } while (performance.now() < until);
    schedule();
  }
  schedule();
  return () => idle ? cancelIdleCallback(id) : cancelAnimationFrame(id);
}

function connectedSection(segments: Segment[], hit: Vector3, length: number) {
  let seed: Segment | undefined;
  let min = Infinity;
  const delta = new Vector3(), q = new Vector3();
  for (const segment of segments) {
    delta.subVectors(segment.b, segment.a);
    const t = q.subVectors(hit, segment.a).dot(delta) / delta.lengthSq();
    q.copy(segment.a).addScaledVector(delta, Math.min(1, Math.max(0, t)));
    const d = q.distanceToSquared(hit);
    if (d < min) { min = d; seed = segment; }
  }
  if (!seed || min > 1e-6) return [];
  const used = new Set([seed]);
  function walk(start: Vector3) {
    const points: Vector3[] = [];
    let remaining = length, last = hit, next = start;
    while (remaining > 0) {
      const step = next.distanceTo(last);
      if (step > remaining) {
        points.push(last.clone().lerp(next, remaining / step));
        break;
      }
      if (step > 1e-7) points.push(next);
      remaining -= step;
      last = next;
      const edge = segments.find(s => !used.has(s) &&
        (s.a.distanceToSquared(last) < 1e-12 || s.b.distanceToSquared(last) < 1e-12));
      if (!edge) break;
      used.add(edge);
      next = edge.a.distanceToSquared(last) < 1e-12 ? edge.b : edge.a;
    }
    return points;
  }
  return [...walk(seed.a).reverse(), hit, ...walk(seed.b)];
}

/** The section contains the insertion axis and crosses the rim, not its tangent. */
export function sectionFrame(loop: Float32Array, hit: Vector3, axis: Vector3) {
  const count = loop.length / 3;
  const center = new Vector3(), p = new Vector3();
  let index = 0, best = Infinity;
  for (let i = 0; i < count; i++) {
    p.fromArray(loop, i*3);
    center.add(p);
    const d = p.distanceToSquared(hit);
    if (d < best) { index = i; best = d; }
  }
  center.divideScalar(count);
  const at = (i: number) => new Vector3().fromArray(loop, ((i + count) % count) * 3);
  const step = Math.max(1, Math.round(count / 40));
  const radial = at(index).sub(center).projectOnPlane(axis);
  const outward = at(index + step).sub(at(index - step)).cross(axis);
  if (outward.lengthSq() < 1e-10 || best > 1) outward.copy(hit).sub(center).projectOnPlane(axis);
  if (outward.lengthSq() < 1e-10) outward.copy(radial);
  if (outward.dot(radial) < 0) outward.negate();
  outward.normalize();
  return { outward, normal: axis.clone().cross(outward).normalize() };
}

/** Snap only to a nearby change of slope, never to an unrelated surface. */
export function snapShoulder(profile: Vector3[], hit: Vector3, tolerance: number) {
  let best = hit, score = 0;
  const left = new Vector3(), right = new Vector3();
  // Sample an equal length on each side. Using whole triangle edges can
  // incorrectly favour a flat point on a long triangle beside a sharp ledge.
  const direction = (index: number, sign: number, target: Vector3) => {
    let remaining = 0.1;
    for (let k = index; k + sign >= 0 && k + sign < profile.length; k += sign) {
      const start = profile[k], end = profile[k + sign];
      const len = start.distanceTo(end);
      if (len >= remaining) {
        target.copy(start).lerp(end, remaining / len);
        break;
      }
      target.copy(end);
      remaining -= len;
    }
    return target.sub(profile[index]).normalize();
  };
  for (let i = 1; i < profile.length - 1; i++) {
    const p = profile[i], distance = p.distanceTo(hit);
    if (distance >= tolerance) continue;
    direction(i, -1, left);
    direction(i, 1, right);
    const bend = 1 + left.dot(right);
    if (bend < 0.06) continue;
    const weight = bend * (1 - distance / tolerance);
    if (weight > score) { score = weight; best = p; }
  }
  return best;
}
