// User tools are independent from the historical WASM mode numbers.
// Old clients can still call 5 and 6. Keep 3 (光滑) separate from the
// adaptive plane/feature tool on 4 (平滑).
export const brushMode = {
  drag: 0, add: 1, remove: 2, smooth: 3, flatten: 4, refine: 7, paint: 8, erase: 9,
} as const;
export type BrushKind = keyof typeof brushMode;
export type MaskOperation = 'paint' | 'erase';

export function maskOperation(mode: number): MaskOperation | undefined {
  return mode === brushMode.paint ? 'paint' : mode === brushMode.erase ? 'erase' : undefined;
}

// Switching between adding/removing protection keeps the same footprint.
export function profileKey(kind: BrushKind) {
  return kind === 'erase' ? 'paint' : kind;
}

function profile(radius = 1.6, strength = .6, hardness = .5) {
  return { radius, strength, hardness, falloff: 'gaussian' as 'gaussian' | 'smoothstep' };
}

export function initialBrushSettings() {
  return {
    drag: profile(), add: profile(), remove: profile(), smooth: profile(),
    flatten: profile(), refine: profile(), paint: profile(1.6, 1, .8),
  };
}

export function protectedVertices(mask: Float32Array | null) {
  let count = 0;
  if (mask) for (const weight of mask) if (weight > 0) count++;
  return count;
}
