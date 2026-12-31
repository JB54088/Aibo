import { BufferAttribute, DynamicDrawUsage, Matrix4, Object3D, Vector3, type MeshStandardMaterial, type BufferGeometry } from 'three';
import type { MaskOperation } from '../features/crown-editor/crownBrush';
import { BrushFootprint } from './BrushFootprint.ts';
import { applyBrushPatches, updateAttribute, updateCrownBuffers } from './CrownBuffers.ts';

type Face = {a:number;b:number;c:number};

/** Draw on the crown's fragments, including curved cusps, in the existing
 * material pass. Radius is measured in model space, as in the Rust brushes. */
export class BrushPreview extends Object3D {
  private footprint?: BrushFootprint;
  private lastHit?: {
    geometry: BufferGeometry; face: Face; offset: number; radius: number;
    index: BufferGeometry['index']; version: number;
    posVersion: number; normalVersion: number; relief: boolean;
  };
  private point = new Vector3();
  private hasSurface = false;
  private uniforms = {
    toBrush: { value: new Matrix4() },
    brushAxis: { value: new Vector3() },
    showBrush: { value: false },
    deformBrush: { value: false },
    arapCore: { value: 0 },
    brushStrength: { value: 0.6 },
    brushHardness: { value: 0.5 },
    brushSmoothstep: { value: false },
    reliefBrush: { value: false },
    showProtection: { value: false },
    maskTool: { value: 0 },
  };

  get maskVisible() { return this.uniforms.showProtection.value; }

  applyPatches(geometry:BufferGeometry,patches:Uint32Array[]){
    applyBrushPatches(geometry,patches,this.footprint);
  }

  setMask(geometry: BufferGeometry, weights: Float32Array | null) {
    this.uniforms.showProtection.value = false;
    if (!weights || weights.length !== geometry.getAttribute('position').count) return;
    const attribute = geometry.getAttribute('crownProtection');
    if (!(attribute instanceof BufferAttribute) || attribute.count !== weights.length) {
      geometry.setAttribute('crownProtection', new BufferAttribute(weights, 1).setUsage(DynamicDrawUsage));
    } else updateAttribute(attribute, weights);
    this.uniforms.showProtection.value = true;
  }

  updateCrown(geometry: BufferGeometry, xyz: Float32Array, normals: Float32Array, inStroke: boolean) {
    const hit = this.lastHit;
    const current = hit && hit.geometry === geometry && hit.index === geometry.index &&
      hit.version === geometry.index?.version;
    updateCrownBuffers(geometry, xyz, normals, inStroke, current ? this.footprint : undefined);
  }

  settings(deform: boolean, strength: number, hardness = 0.5, falloff: 'gaussian'|'smoothstep' = 'gaussian', arapCore = 0, painting?: MaskOperation, relief = false) {
    const changed = this.uniforms.reliefBrush.value !== relief;
    this.uniforms.reliefBrush.value = relief;
    this.uniforms.maskTool.value = painting === 'paint' ? 1 : painting === 'erase' ? -1 : 0;
    this.uniforms.arapCore.value = arapCore;
    this.uniforms.deformBrush.value = deform;
    this.uniforms.brushStrength.value = strength;
    this.uniforms.brushHardness.value = hardness;
    this.uniforms.brushSmoothstep.value = falloff === 'smoothstep';
    const last = this.lastHit;
    if (this.visible && last && (changed || last.radius !== this.scale.x)) {
      this.project(last.geometry, this.point, last.face, last.offset);
    }
  }

  project(geometry: BufferGeometry, p: Vector3, face: Face, offset: number) {
    const {index} = geometry;
    if (!index) {
      this.hasSurface = false;
      this.lastHit = undefined;
      return;
    }
    const posVersion=(geometry.attributes.position as BufferAttribute).version;
    const normalVersion=(geometry.attributes.normal as BufferAttribute | undefined)?.version ?? -1;
    const relief=this.uniforms.reliefBrush.value, last=this.lastHit;
    // A click normally starts at exactly the last hover. Reuse its measured
    // footprint only while the surface, vertex normals and tool still match.
    if (last && last.geometry===geometry && last.index===index && last.version===index.version &&
        last.posVersion===posVersion && last.normalVersion===normalVersion && last.relief===relief &&
        last.offset===offset && last.radius===this.scale.x && this.point.equals(p) &&
        last.face.a===face.a && last.face.b===face.b && last.face.c===face.c &&
        this.footprint?.attribute===geometry.attributes.brushDistance) return;
    if (!this.footprint || this.footprint.attribute !== geometry.attributes.brushDistance ||
        !this.lastHit || this.lastHit.index !== index || this.lastHit.version !== index.version) {
      this.footprint = new BrushFootprint(geometry);
    }
    this.point.copy(p);
    this.lastHit = {geometry, face, offset, radius:this.scale.x, index, version:index.version, posVersion, normalVersion, relief};
    this.hasSurface = this.footprint.update(geometry, p, face, this.scale.x, offset, this.uniforms.reliefBrush.value);
    this.uniforms.brushAxis.value.copy(this.footprint.axis);
  }

  bind(material: MeshStandardMaterial) {
    this.uniforms.showProtection.value = false;
    this.footprint = undefined;
    this.lastHit = undefined;
    this.hasSurface = false;
    material.onBeforeRender = () => {
      this.uniforms.showBrush.value = this.visible && this.hasSurface;
      if (this.uniforms.showBrush.value) this.uniforms.toBrush.value.copy(this.matrixWorld).invert();
    };
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = `
        uniform mat4 toBrush;
        uniform vec3 brushAxis;
        varying vec3 brushPoint;
        attribute float brushDistance;
        attribute float crownProtection;
        varying float protectionWeight;
        varying float surfaceD;
        varying float brushFacing;
      ` +
        shader.vertexShader.replace('#include <project_vertex>', `
          #include <project_vertex>
          surfaceD = brushDistance;
          protectionWeight = crownProtection;
          brushFacing = smoothstep(0.0, 0.5, dot(normal, brushAxis));
          brushPoint = (toBrush * modelMatrix * vec4(transformed, 1.0)).xyz;
        `);
      shader.fragmentShader = `
        uniform bool showBrush;
        uniform bool showProtection;
        uniform float maskTool;
        varying float protectionWeight;
        varying float surfaceD;
        varying float brushFacing;
        uniform bool deformBrush;
        uniform float arapCore;
        uniform float brushStrength;
        uniform float brushHardness;
        uniform bool brushSmoothstep;
        uniform bool reliefBrush;
        varying vec3 brushPoint;
      ` + shader.fragmentShader.replace('#include <colorspace_fragment>', `
        #include <colorspace_fragment>
        if (showProtection && gl_FrontFacing) {
          vec3 violet = vec3(0.39, 0.17, 0.80);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, violet, 0.80 * clamp(protectionWeight, 0.0, 1.0));
        }
        if (showBrush && gl_FrontFacing) {
          // Same radial profile as Profile::weight in api/brush.rs.
          float d = surfaceD;
          float h = 2.0 * brushHardness - 1.0;
          float core = 0.7 * max(0.0, h);
          float t = maskTool == 0.0 ? d : max(0.0, (d - 0.18) / 0.82);
          float u = clamp((t - core) / (1.0 - core), 0.0, 1.0);
          u *= 1.0 - min(0.0, h) * (1.0 - u);
          float radial = brushSmoothstep ? 1.0 - smoothstep(0.0, 1.0, u)
            : reliefBrush ? exp(-1.32040385 * u*u) * (1.0 - smoothstep(0.0, 1.0, u*u))
            : exp(-2.0 * u*u) * (1.0 - smoothstep(0.75, 1.0, u));
          float weight = brushStrength * brushFacing * radial;
          float px = clamp(fwidth(d), 0.0001, 0.15);
          float outline = 1.0 - smoothstep(0.35, 1.25, abs(d - 1.0) / px);
          vec3 blue = maskTool > 0.0 ? vec3(0.36, 0.03, 0.70) :
            maskTool < 0.0 ? vec3(0.00, 0.58, 0.47) : vec3(0.09, 0.31, 0.99);
          if (deformBrush && arapCore > 0.0) {
            float inside = 1.0 - smoothstep(arapCore - px, arapCore + px, d);
            vec3 tint = mix(blue, vec3(0.0, 0.84, 0.76), inside);
            float fade = 1.0 - smoothstep(arapCore, 1.0, d);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, tint, brushFacing * (0.32 * fade + 0.24 * inside));
            outline = max(outline, 1.0 - smoothstep(0.35, 1.25, abs(d-arapCore) / px));
          } else if (deformBrush) {
            vec2 uvGrid = brushPoint.xy * 7.0;
            vec2 lines = abs(fract(uvGrid + 0.5) - 0.5) / max(fwidth(uvGrid), vec2(0.0001));
            float grid = 1.0 - smoothstep(0.10, 0.85, min(lines.x, lines.y));
            float fade = 1.0 - smoothstep(0.96, 1.0, d);
            vec3 tint = mix(vec3(0.02, 0.52, 0.98), vec3(0.02, 0.91, 0.65), weight);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, tint, fade * (0.25 * brushFacing + 0.40 * weight));
            outline = max(outline, grid * fade * 0.67);
          } else {
            if (maskTool == 0.0) {
              blue = vec3(0.04,0.60,0.63);
              float innerRadius = 0.12 + 0.20 * brushHardness;
              outline = max(outline, 1.0 - smoothstep(0.25, 1.1, abs(d-innerRadius)/px));
              gl_FragColor.rgb = mix(gl_FragColor.rgb, blue, weight * 0.035);
            } else {
              gl_FragColor.rgb = mix(gl_FragColor.rgb, blue, weight * 0.14);
              float inner = abs(radial - 0.5) / clamp(fwidth(radial), 0.0001, 0.15);
              outline = max(outline, 1.0 - smoothstep(0.2, 1.1, inner));
            }
          }
          gl_FragColor.rgb = mix(gl_FragColor.rgb, blue, outline * brushFacing);
        }
      `);
    };
  }
}
