import { BufferAttribute, BufferGeometry, Mesh, MeshStandardMaterial, type Group } from 'three';
import type { Geometry } from '../features/model-builder/types';
import { prepareSurface } from '../features/margin-editor/marginSection.ts';

export type PrintLayer = {
  key: string;
  geometry: Geometry;
  /** Column-major rigid transform from the printer bed to the original scan, in mm. */
  toScan: number[];
};

type Part = Mesh<BufferGeometry, MeshStandardMaterial>;

function makePart(key: string, data: Geometry): Part {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(data.positions, 3));
  const color = data.colors ?? data.tones;
  if (color) geometry.setAttribute('color', new BufferAttribute(color, 3));
  geometry.setIndex(new BufferAttribute(data.indices, 1));
  if (data.normals) geometry.setAttribute('normal', new BufferAttribute(data.normals, 3));
  else geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  const die = /die/i.test(key);
  const material = new MeshStandardMaterial({
    color: data.colors ? 0xffffff : die ? 0xb6c4d5 : 0xbcbdbc,
    vertexColors: !!color,
    roughness: 0.83,
    // The scan, printed arch and extra die can have identical surface patches.
    // Resolve these in the depth buffer without offsetting any actual geometry.
    polygonOffset: true,
    polygonOffsetFactor: die ? 1 : 2,
    polygonOffsetUnits: die ? 2 : 4,
  });
  const part = new Mesh(geometry, material);
  part.name = key;
  part.matrixAutoUpdate = false;
  // Only for navigation and occlusion queries. Print parts are never edit targets.
  geometry.addEventListener('dispose', prepareSurface(geometry));
  return part;
}

/** Reuse GPU buffers when the other jaw finishes or a visibility slider moves. */
export class PrintAssembly {
  readonly parts = new Map<string, Part>();

  update(parent: Group, layers: PrintLayer[], alpha: Record<string, number>) {
    const active = new Map(layers.map(layer => [layer.key, layer]));
    for (const [key, obj] of this.parts) {
      const data = active.get(key)?.geometry;
      if (data && obj.geometry.attributes.position.array === data.positions &&
          obj.geometry.index?.array === data.indices) continue;
      obj.removeFromParent();
      obj.geometry.dispose();
      obj.material.dispose();
      this.parts.delete(key);
    }
    for (const [key, { geometry, toScan }] of active) {
      let obj = this.parts.get(key);
      if (!obj) {
        obj = makePart(key, geometry);
        this.parts.set(key, obj);
        parent.add(obj);
      }
      obj.matrix.fromArray(toScan);
      obj.matrixWorldNeedsUpdate = true;
      const opacity = (alpha[key] ?? 100) / 100;
      obj.visible = opacity > 0;
      obj.material.opacity = opacity;
      obj.material.depthWrite = opacity === 1;
      if (obj.material.transparent !== (opacity < 1)) {
        obj.material.transparent = opacity < 1;
        obj.material.needsUpdate = true;
      }
    }
  }
}
