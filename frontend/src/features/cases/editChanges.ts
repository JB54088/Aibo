import type { MeshBuffers } from '../../workers/worker';

// Brush previews write into the displayed position and normal buffers before
// mouse-up. Indices are immutable and replaced on a topology change.
export function keepMesh<T extends MeshBuffers>(mesh:T):T {
  return {...mesh,positions:mesh.positions.slice(),normals:mesh.normals.slice()};
}

export function sameValues(a?:ArrayLike<number>|null,b?:ArrayLike<number>|null,tolerance=0) {
  if (a===b) return true;
  if (!a || !b || a.length!==b.length) return false;
  for (let i=0;i<a.length;i++) {
    if (a[i]!==b[i] && !(Math.abs(a[i]-b[i])<=tolerance)) return false;
  }
  return true;
}

export function sameMesh(a:MeshBuffers|null,b:MeshBuffers|null) {
  return sameValues(a?.indices,b?.indices) && sameValues(a?.positions,b?.positions);
}

export function sameMask(a:Float32Array|null,b:Float32Array|null) {
  if (!a || !b) return !(a??b)?.some(v=>v!==0);
  return sameValues(a,b);
}
