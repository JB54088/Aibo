// Indices 0–6 match the Rust geometry modes. Topology changes and mask
// operations each have their own RPC, separate from positional edits.
export const brushKinds = ['drag','add','remove','smooth','flatten','feature','rbf','refine','paint','erase'] as const;
export type BrushKind = typeof brushKinds[number];
export type MaskOperation = 'paint' | 'erase';

export function maskOperation(mode: number): MaskOperation | undefined {
  const kind = brushKinds[mode];
  return kind === 'paint' || kind === 'erase' ? kind : undefined;
}

export function isPull(kind: BrushKind) {
  return kind === 'drag' || kind === 'rbf';
}

export function initialBrushSettings() {
  return brushKinds.map((kind, mode) => ({
    radius: kind === 'rbf' ? 3.2 : 1.6,
    strength: maskOperation(mode) ? 1 : .6,
    hardness: maskOperation(mode) ? .8 : .5,
    falloff: 'gaussian' as 'gaussian' | 'smoothstep',
  }));
}

export function protectedVertices(mask: Float32Array | null) {
  let count = 0;
  if (mask) for (const weight of mask) if (weight > 0) count++;
  return count;
}
