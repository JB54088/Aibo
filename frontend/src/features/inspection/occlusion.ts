// The colour range is a display choice. It never changes the contact threshold,
// direction of measurement, solver inputs or the crown itself.
export function occlusionMap(values: Float32Array, threshold: number, nearOnly: boolean, fixedLimit?:number,
  previous?:{values:Float32Array; colors:Float32Array; limit:number}) {
  let min = Infinity;
  let valid = 0;
  let near = 0;
  const cutoff = Math.fround(threshold);
  for (const v of values) {
    if (!Number.isFinite(v) || v >= 99) continue;
    valid++;
    min = Math.min(min, v);
    if (v <= cutoff) near++;
  }
  // Keep the 0 and threshold colour boundaries fixed. Show the closest region
  // even when the entire surface is farther away than the chosen threshold.
  const limit = nearOnly ? threshold : fixedLimit ?? Math.ceil(Math.max(
    1, threshold + 0.5, (valid ? min : 0) + 1.5
  ) * 10) / 10;
  // The caller supplies the prior frame only for the same threshold and
  // visibility mode. A changed automatic scale invalidates every colour.
  const cached = previous?.limit===limit && previous.values.length===values.length ? previous : null;
  const colors = cached ? cached.colors.slice() : new Float32Array(values.length * 3);
  for (let i=0; i<values.length; i++) {
    const v = values[i];
    if (cached && Object.is(cached.values[i],v)) continue;
    let r = 1, g = 0.95, b = 0.8;
    if (Number.isFinite(v) && v < 99) {
      if (v < 0) {
        r = 0.015; g = Math.max(0.12, 1 + 8*v); b = 1;
      } else if (v <= cutoff) {
        const t = v / cutoff;
        r = Math.min(1, (1-t)*2); g = Math.min(1, t*2); b = 0.01;
      } else if (!nearOnly && v <= limit) {
        const t = (v-threshold)/(limit-threshold);
        // Keep blue exclusive to negative gaps, including under viewport lighting.
        r = 0.015 + 0.35*t;
        g = 0.90 - 0.20*t;
        b = 0.045 + 0.53*t;
      }
    }
    colors[3*i] = r;
    colors[3*i+1] = g;
    colors[3*i+2] = b;
  }
  return {colors, limit, valid, near, min:valid ? min : null};
}

export type GapScale = {low: number; high: number; proximal: boolean};

// Display only. Never write the combined minimum back to the measured fields
// used for occlusal statistics, contact fitting, or export.
export function crownGapMap(opposing: Float32Array, scale: GapScale, mesial?: Float32Array, distal?: Float32Array) {
  const n = opposing.length;
  const near = scale.proximal && mesial?.length === n ? mesial : undefined;
  const far = scale.proximal && distal?.length === n ? distal : undefined;
  const values = near || far ? opposing.slice() : opposing;
  const colors = new Float32Array(n * 3);
  const high = Math.fround(scale.high);
  for (let i = 0; i < n; i++) {
    let v = opposing[i];
    if (near || far) {
      if (near && Number.isFinite(near[i]) && near[i] < 99 && (!Number.isFinite(v) || near[i] < v)) v = near[i];
      if (far && Number.isFinite(far[i]) && far[i] < 99 && (!Number.isFinite(v) || far[i] < v)) v = far[i];
      values[i] = v;
    }
    let r = 1, g = 0.95, b = 0.8;
    if (Number.isFinite(v) && v <= high) {
      if (v < 0) {
        r = 0.015; g = Math.max(0.12, 1 - v / scale.low); b = 1;
      } else {
        const t = 2 * v / high;
        r = Math.min(1, 2 - t); g = t <= 1 ? t : 1 - (t - 1) * 0.75; b = 0.01;
      }
    }
    colors[3*i] = r;
    colors[3*i+1] = g;
    colors[3*i+2] = b;
  }
  return {values, colors};
}
