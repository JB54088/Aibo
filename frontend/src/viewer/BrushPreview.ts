import { Matrix4, Object3D, type MeshStandardMaterial } from 'three';

/** Draw on the crown's fragments, including curved cusps, in the existing
 * material pass. Radius is measured in model space, as in the Rust brushes. */
export class BrushPreview extends Object3D {
  private uniforms = {
    toBrush: { value: new Matrix4() },
    showBrush: { value: false },
    deformBrush: { value: false },
    brushStrength: { value: 0.6 },
  };

  settings(deform: boolean, strength: number) {
    this.uniforms.deformBrush.value = deform;
    this.uniforms.brushStrength.value = strength;
  }

  bind(material: MeshStandardMaterial) {
    material.onBeforeRender = () => {
      this.uniforms.showBrush.value = this.visible;
      if (this.visible) this.uniforms.toBrush.value.copy(this.matrixWorld).invert();
    };
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = 'uniform mat4 toBrush; varying vec3 brushPoint;\n' +
        shader.vertexShader.replace('#include <project_vertex>', `
          #include <project_vertex>
          brushPoint = (toBrush * modelMatrix * vec4(transformed, 1.0)).xyz;
        `);
      shader.fragmentShader = `
        uniform bool showBrush;
        uniform bool deformBrush;
        uniform float brushStrength;
        varying vec3 brushPoint;
      ` + shader.fragmentShader.replace('#include <colorspace_fragment>', `
        #include <colorspace_fragment>
        if (showBrush) {
          float d = length(brushPoint);
          float px = max(fwidth(d), 0.0001);
          float outline = 1.0 - smoothstep(0.35, 1.25, abs(d - 1.0) / px);
          vec3 blue = vec3(0.09, 0.31, 0.99);
          if (deformBrush) {
            vec2 uvGrid = brushPoint.xy * 7.0;
            vec2 lines = abs(fract(uvGrid + 0.5) - 0.5) / max(fwidth(uvGrid), vec2(0.0001));
            float grid = 1.0 - smoothstep(0.10, 0.85, min(lines.x, lines.y));
            float fade = 1.0 - smoothstep(0.96, 1.0, d);
            float weight = brushStrength * pow(max(1.0 - d*d, 0.0), 2.0);
            vec3 tint = mix(vec3(0.02, 0.52, 0.98), vec3(0.02, 0.91, 0.65), weight);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, tint, fade * (0.25 + 0.40 * weight));
            outline = max(outline, grid * fade * 0.67);
          } else {
            float inner = mix(0.10, 0.88, brushStrength);
            outline = max(outline, 1.0 - smoothstep(0.2, 1.1, abs(d - inner) / px));
          }
          gl_FragColor.rgb = mix(gl_FragColor.rgb, blue, outline);
        }
      `);
    };
  }
}
