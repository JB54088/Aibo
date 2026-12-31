import type { PreparationDelta } from './preparationSync'
import type { Options } from './types'
import { sameTeeth, type ArchTeeth } from './teeth.ts'

export type Job = { file: File; texture?: File; sample: boolean; tooth: number; initial: Options; preparation?: PreparationDelta; teeth?: ArchTeeth }

// printOptions returns small plain records and arrays, including a copy of
// the complete margin. Compare without rounding or serialising invalid values.
function sameOptions(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length &&
      a.every((v, i) => sameOptions(v, b[i]))
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k =>
    Object.hasOwn(b, k) && sameOptions(Reflect.get(a, k), Reflect.get(b, k)))
}

// Preparation buffers may be regenerated on a crown-only edit. Keep the
// worker's source only when the correspondence and both positions still match.
function samePreparation(a?: PreparationDelta, b?: PreparationDelta) {
  if (a === b) return true
  if (!a || !b || a.source !== b.source || a.vertexCount !== b.vertexCount ||
      a.triangleCount !== b.triangleCount) return false
  for (const key of ['ids', 'before', 'after'] as const) {
    const x = a[key], y = b[key]
    if (x.length !== y.length) return false
    for (let i = 0; i < x.length; i++) if (!Object.is(x[i], y[i])) return false
  }
  return true
}

// Compare the effective inputs for ONE arch. Never reuse an earlier STL
// from a different worker, even for two files with the same name and size.
export function reconcileJob(previous?: Job, next?: Job): Job | undefined {
  if (!previous || !next || previous === next || previous.file !== next.file ||
      previous.texture !== next.texture || !sameTeeth(previous.teeth,next.teeth) ||
      previous.sample !== next.sample || !samePreparation(previous.preparation, next.preparation)) return next
  if (previous.tooth === next.tooth && sameOptions(previous.initial, next.initial)) return previous
  return previous.preparation === next.preparation && previous.teeth === next.teeth ? next :
    { ...next, preparation: previous.preparation, teeth: previous.teeth }
}
