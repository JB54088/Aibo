import type { Point3 } from './channel'

export const operations = ['translate','rotate','scale','occlusal'] as const
export type ArapKind = typeof operations[number]
export type ArapCommand = {
  kind: ArapKind
  axis: Point3
  core: number
  amount: number
  final?: boolean
}

export function encodeArap(command: ArapCommand) {
  const {kind,axis,amount,core} = command
  const code = operations.indexOf(kind)
  if (code < 0 || !Number.isFinite(amount) || !(core >= .1 && core <= .65))
    throw Error('保形变形参数无效')
  if (axis?.length !== 3 || !axis.every(Number.isFinite) || Math.hypot(...axis) < 1e-8)
    throw Error('变形轴无效，请选择有效方向')
  return [code,...axis,amount,core,command.final ? 1 : 0]
}

// Screen-plane distances are in model mm. Radians and log scale are
// additive, so coalescing intermediate previews preserves the exact pose.
export function gestureAmount(kind:ArapKind, [right,up]:[number,number]) {
  if (kind === 'rotate') return right * (Math.PI/12)
  if (kind === 'scale') return up * Math.log(1.2)
  if (kind === 'occlusal') return up
  return 0
}

export function deformationAxis(basis:'auto'|'x'|'y'|'z', upper:boolean, design?:number[]):Point3 {
  const sign = upper ? -1 : 1
  if (basis==='x') return [1,0,0]
  if (basis==='y') return [0,1,0]
  if (basis==='z') return [0,0,1]
  if (design?.length===3 && design.every(Number.isFinite) && Math.hypot(...design)>1e-8) {
    const length = Math.hypot(...design)
    return [design[0]/length,design[1]/length,design[2]/length]
  }
  return [0,0,sign]
}
