import { useEffect, useRef } from 'react'
import * as T from 'three'
import { DentalCameraControls } from '../../../viewer/DentalCameraControls'
import { DentalCamera } from '../../../viewer/DentalCamera'
import { standardDirections, standardDistance } from '../../../viewer/standardView'
import type { Geometry, XY } from '../types'
import type { Overlap, SeatingPreview } from '../geometry/crownFit'
import type { SeatingPath } from '../geometry/seatingPath'

function sceneFor(canvas: HTMLCanvasElement, select: (i: number) => void, locate: () => ((p: XY) => void) | undefined) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  const scene = new T.Scene()
  const camera = new DentalCamera(32)
  camera.position.set(0, -100, 75)
  const controls = new DentalCameraControls(camera, canvas)
  controls.smoothZoom = true
  const draw = () => renderer.render(scene, camera)
  controls.onChange = draw
  // Keep the light oblique even when the camera is far from the origin.
  // A head-on light washes out the wall profile and the drilled port lips.
  const key = new T.DirectionalLight(0xfffcf8, 2.25)
  const fill = new T.DirectionalLight(0xf8fbff, 0.72)
  key.position.set(-4, 5, 6)
  fill.position.set(6, -2, 2)
  camera.add(key, key.target, fill, fill.target)
  scene.add(camera, new T.HemisphereLight(0xffffff, 0xe9efff, 1.02))
  const printColor = 0xbcbdbc
  const materials = [printColor, printColor].map(color =>
    new T.MeshStandardMaterial({ color, roughness: 0.8, side: T.DoubleSide }))
  const model = new T.Mesh(new T.BufferGeometry(), materials)
  const line = new T.LineLoop(new T.BufferGeometry(), new T.LineBasicMaterial({ color: 0x234dff }))
  const dots = new T.InstancedMesh(new T.SphereGeometry(0.55, 16, 10), new T.MeshBasicMaterial(), 16)
  const marker = new T.Mesh(new T.SphereGeometry(0.18, 20, 12), new T.MeshBasicMaterial({ color:0xee5109 }))
  marker.visible = false
  const obstruction = new T.Mesh(new T.SphereGeometry(0.13,16,12),
    new T.MeshBasicMaterial({ color:0x7d37ca }))
  obstruction.visible = false
  // The actual boolean intersection is inside both solids. Show it as
  // an X-ray overlay, separate from the printable mesh and all picking.
  const collision = new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({
    color:0xe83146, side:T.DoubleSide, depthTest:false, depthWrite:false,
    transparent:true, opacity:0.72,
  }))
  collision.renderOrder = 2
  collision.visible = false
  const crown = new T.Mesh(new T.BufferGeometry(),new T.MeshStandardMaterial({
    color:0x5495ff, roughness:0.6, transparent:true, opacity:0.67, depthWrite:false,
  }))
  const touch = new T.Mesh(new T.SphereGeometry(0.14,18,14),
    new T.MeshBasicMaterial({color:0x008578,transparent:true,depthTest:false,depthWrite:false}))
  crown.visible = touch.visible = false
  touch.renderOrder = 3
  scene.add(model, line, dots, marker, obstruction, collision, crown, touch)
  let current: Geometry | undefined
  let fitted = false
  let sized = false
  const resize = new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = canvas
    if (!w || !h) return
    renderer.setSize(w, h, false)
    sized = true
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    if (!fitted && current) fit()
    draw()
  })
  resize.observe(canvas)
  function fit() {
    const box = model.geometry.boundingBox!
    box.getCenter(controls.target)
    camera.position.set(0.25, -1, 0.85).setLength(standardDistance(box, camera)).add(controls.target)
    controls.aim()
    fitted = true
  }
  function pick(e: PointerEvent) {
    const place = locate()
    if ((!dots.visible && !place) || e.button !== 0) return
    const box = canvas.getBoundingClientRect()
    const ray = new T.Raycaster()
    ray.setFromCamera(new T.Vector2(
      2 * (e.clientX - box.left) / box.width - 1, 1 - 2 * (e.clientY - box.top) / box.height,
    ), camera)
    if (place) {
      const hit = ray.intersectObject(model)[0]
      if (hit) {
        e.stopImmediatePropagation()
        place([hit.point.x, hit.point.y])
      }
      return
    }
    const hit = ray.intersectObject(dots)[0]
    if (hit?.instanceId != null) {
      e.stopImmediatePropagation()
      select(hit.instanceId)
    }
  }
  canvas.addEventListener('pointerdown', pick, true)
  return {
    update(data: Geometry, scanFaces: number, active: number, boundary: boolean, risk?: [number,number,number]) {
      marker.visible = !!risk
      if (risk) marker.position.fromArray(risk)
      if (current !== data) {
        const g = new T.BufferGeometry()
        g.setAttribute('position', new T.BufferAttribute(data.positions, 3))
        const color = data.colors ?? data.tones
        if (color) g.setAttribute('color', new T.BufferAttribute(color, 3))
        for (const material of materials) {
          material.vertexColors = !!color
          material.color.set(data.colors ? 0xffffff : printColor)
          material.needsUpdate = true
        }
        g.setIndex(new T.BufferAttribute(data.indices, 1))
        if (data.normals) g.setAttribute('normal', new T.BufferAttribute(data.normals,3))
        else g.computeVertexNormals()
        g.computeBoundingBox()
        camera.cover(g.boundingBox!.clone().expandByScalar(30),controls.target)
        controls.minDistance = 0.5
        controls.maxDistance = Math.max(100,standardDistance(g.boundingBox!,camera)*8)
        g.addGroup(0, scanFaces * 3, 0)
        if (scanFaces * 3 < data.indices.length) g.addGroup(scanFaces * 3, data.indices.length - scanFaces * 3, 1)
        model.geometry.dispose()
        model.geometry = g
        line.geometry.dispose()
        line.geometry = new T.BufferGeometry().setAttribute('position', new T.BufferAttribute(data.boundary, 3))
        dots.count = data.handles.length / 3
        for (let i = 0; i < dots.count; i++) {
          const p = new T.Vector3().fromArray(data.handles, 3 * i)
          dots.setMatrixAt(i, new T.Matrix4().setPosition(p))
        }
        dots.instanceMatrix.needsUpdate = true
        dots.computeBoundingSphere()
        current = data
        if (!fitted && sized) fit()
      }
      line.visible = boundary
      dots.visible = boundary && dots.count > 0
      for (let i = 0; i < dots.count; i++) dots.setColorAt(i, new T.Color(i === active ? 0xff6019 : 0x305bfc))
      if (dots.instanceColor) dots.instanceColor.needsUpdate = true
      draw()
    },
    details(roof?: [number,number,number], overlap?: Overlap) {
      obstruction.visible = !!roof
      if (roof) obstruction.position.fromArray(roof)
      collision.visible = !!overlap?.mesh
      collision.geometry.dispose()
      collision.geometry = new T.BufferGeometry()
      if (overlap?.mesh) {
        collision.geometry.setAttribute('position',new T.BufferAttribute(overlap.mesh.positions,3))
        collision.geometry.setIndex(new T.BufferAttribute(overlap.mesh.indices,1))
      }
      draw()
    },
    prepareMotion(motion?: SeatingPreview) {
      crown.geometry.dispose()
      crown.geometry = new T.BufferGeometry()
      if (motion) {
        crown.geometry.setAttribute('position',new T.BufferAttribute(motion.crown.positions,3))
        crown.geometry.setIndex(new T.BufferAttribute(motion.crown.indices,1))
        crown.geometry.computeVertexNormals()
      }
    },
    pose(motion?: SeatingPreview, path?: SeatingPath, distance?: number) {
      crown.visible = !!motion && distance != null
      if (motion && distance != null) crown.position.fromArray(motion.axis).multiplyScalar(distance)
      touch.visible = !!path?.point && distance === path.first
      if (touch.visible) touch.position.fromArray(path!.point!)
      draw()
    },
    locatePoint(point: [number,number,number]) {
      controls.transitionTo(new T.Vector3(0,0,1),18,new T.Vector3(...point))
    },
    view(index: number) {
      const box = model.geometry.boundingBox!
      controls.transitionTo(new T.Vector3(...standardDirections[index]), standardDistance(box, camera), box.getCenter(new T.Vector3()))
    },
    dispose() {
      resize.disconnect()
      canvas.removeEventListener('pointerdown', pick, true)
      controls.dispose()
      dots.dispose()
      for (const o of [model, line, dots, marker, obstruction, collision, crown, touch]) o.geometry.dispose()
      for (const m of [...materials, line.material, dots.material, marker.material, obstruction.material, collision.material,
        crown.material, touch.material]) m.dispose()
      renderer.dispose()
    },
  }
}

export default function Preview({ geometry, scanFaces, active, select, boundary, place, risk, roof, overlap,
  motion, path, distance, seek }: {
  motion?: SeatingPreview
  path?: SeatingPath
  distance?: number
  seek: (distance:number) => void
  roof?: [number,number,number]
  overlap?: Overlap
  risk?: [number,number,number]
  place?: (p: XY) => void
  geometry: Geometry; scanFaces: number; active: number; select: (i: number) => void; boundary: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const placement = useRef(place)
  useEffect(() => { placement.current = place }, [place])
  const scene = useRef<ReturnType<typeof sceneFor> | null>(null)
  useEffect(() => {
    const s = sceneFor(ref.current!, select, () => placement.current)
    scene.current = s
    return () => s.dispose()
  }, [select])
  useEffect(() => {
    scene.current?.update(geometry, scanFaces, active, boundary, risk)
  }, [geometry, scanFaces, active, boundary, select, risk])
  useEffect(() => { scene.current?.details(roof,overlap) },[roof,overlap,select])
  useEffect(() => { scene.current?.prepareMotion(motion) },[motion,select])
  useEffect(() => { scene.current?.pose(motion,path,distance) },[motion,path,distance,select])
  return <>
    <canvas ref={ref} aria-label="打印模型三维预览" />
    <div className="mb-points">
      {path?.point && <button className="mb-risk mb-first" onClick={() => {
        seek(path.first!)
        scene.current?.locatePoint(path.point!)
      }}>定位首次接触</button>}
      {risk && <button className="mb-risk" onClick={() => scene.current?.locatePoint(risk)}>定位切口高点</button>}
      {roof && <button className="mb-risk mb-roof" onClick={() => scene.current?.locatePoint(roof)}>定位沟顶遮挡</button>}
      {overlap?.point && <button className="mb-risk mb-overlap" onClick={() => scene.current?.locatePoint(overlap.point!)}>定位牙冠重叠</button>}
    </div>
    <div className="mb-views">{['正视', '后视', '顶视', '底视', '左视', '右视'].map((name, i) =>
      <button key={name} onClick={() => scene.current?.view(i)}>{name}</button>)}</div>
  </>
}
