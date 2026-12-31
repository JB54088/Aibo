import type { PreparationDelta } from './preparationSync'
import type { ArchTeeth } from './teeth'

export type Arch = 'upper' | 'lower'
export type XY = [number, number]
export type Finish = {
  mode: 'solid' | 'hollow' | 'die' | 'honeycomb'
  extra?: boolean
  planes?: [number, number, number, number][]
  // Target and its margin use the original scan frame. Only the worker sets
  // the top-level margin, after registration in the current print frame.
  target?: { point: number[]; range: '全颌' | '半颌' | '局部'; mid: number[]; axis: number[]; margin?: number[] }
  margin?: number[]
  // Crown removal vector in scanner coordinates. Only an independent,
  // grooved duplicate may tilt its collar. A keyed socket stays bed-normal.
  removalAxis?: number[]
  groove?: { width: number; gingival: number; top: number } | null
  // Opt in per tooth. The prescribed offset and groove width are upper limits.
  adaptive?: boolean
  variableGroove?: boolean
  offset: number
  taper: number
  wall: number
  diameter: number
  drains: (XY | null)[]
  center: XY | null
  width: number
  depth: number
  angle: number
  clearance: number
}
export const initialFinish = (): Finish => ({
  mode: 'solid', wall: 2, diameter: 3, drains: [null, null], center: null,
  width: 9, depth: 11, angle: 0, clearance: 0.12, offset: 0.8, taper: 3,
})
export type Options = {
  finish: Finish
  automatic: boolean
  trim: number
  profile: number[]
  tilt: number[]
  flip: boolean
  height: number
  thickness: number
  outset: number
  plate: boolean
  flush?: boolean
}
export const defaults = (): Options => ({
  finish: initialFinish(),
  automatic: true, trim: 0.4, profile: Array(16).fill(0), tilt: [0, 0, 0], flip: false,
  height: 6, thickness: 2, outset: 1.5, plate: false,
})
export type Scan = {
  removed: number; patched: number; repaired: number; votes: number; closed: boolean; original: number
  peripheralOpening?: boolean; peripheralCount?: number
  sourceToScan?: number[]; colorSource?: string; colorWarning?: string
  teethWarning?: string
}
export type Report = {
  toScan: number[]
  bandDepth?: number | null
  retained?: number | null
  cells?: number
  honeycomb?: { across: number; ports: number; links: number; diameter: number }
  baseProfile?: 'arch' | 'smooth' | 'direct' | 'flange' | 'plate'
  dieError?: string
  baseNotice?: string
  sidewall?: 'standard' | 'short' | 'vertical' | 'guided'
  teethWarning?: string
  labeledTeeth?: number; labeledPoints?: number; unmatchedPoints?: number; gingivalBand?: number
  trimmedHighPoints?: number
  excludedOverhangs?: number
  dieMethod?: 'margin' | 'manual'
  dieOffset?: number
  dieTaper?: number
  contour?: { min:number; max:number; originalRise:number; adjusted:boolean; path:XY[] }
  grooveWidths?: { min:number; max:number; limited:number; samples:number; path:XY[] }
  grooveVolume?: number
  grooveChips?: number
  grooveRefined?: boolean
  dieClearance?: number
  dieTravel?: number
  dieGap?: number
  marginDeviation?: number
  dieWarning?: string
  dieRiskRise?: number
  relief?: { axis: number[]; originalRise: number; shoulderVolume: number; protectedVertices: number; projection: number }
  dieSuggestedOffset?: number
  dieSuggestedRise?: number
  grooveAudit?: {
    samples: number; cutSamples: number; residual: number; roof: number; maxRoof: number
    roofPoint?: [number,number,number]
  }
  preparationVertices?: number
  dieRiskPoint?: [number, number, number]
  wall?: number; outlets?: XY[]; dieFaces?: number; dieVolume?: number
  faces: number; scanFaces: number; size: number[]; volume: number; patched: number; boundary: number; adjustment: number
}
export type Geometry = {
  positions: Float32Array; indices: Uint32Array; boundary: Float32Array; handles: Float32Array
  normals?: Float32Array
  colors?: Float32Array
  tones?: Float32Array
  // Only for hard edges on the printable base. Each preview duplicate maps to
  // its source index in the validated print mesh.
  floorSources?: Uint32Array
}
export type Request = { id: number } & (
  | { action: 'open'; bytes: ArrayBuffer; kind: string; texture?: File; sample?: Arch; sampleFocus?: number[]; preparation?: PreparationDelta; teeth?: ArchTeeth }
  | { action: 'build'; settings: Options }
  | { action: 'export'; die?: boolean }
)
export type Reply = { id: number } & (
  | { action: 'open'; info: Scan; geometry: Geometry }
  | { action: 'build'; report: Report; geometry: Geometry; die?: Geometry }
  | { action: 'export'; bytes: Uint8Array<ArrayBuffer> }
  | { action: 'error'; error: string; baseReady?: boolean }
)
