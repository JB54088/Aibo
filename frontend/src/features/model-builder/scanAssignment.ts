import { scanDirectory, scanRole } from '../../lib/scanSelection.ts'
import { matchArches } from './casePlan.ts'
import type { ScanResult } from './scanPreflight'
import type { Arch } from './types'

export type Assignment = Record<Arch, number>

// For independent printing, either jaw can be loaded on its own. This
// mapping must never override the registration used for crown contacts.
export function suggestScans(files: File[], preflight: ScanResult | undefined, tooth: number): Assignment {
  const result = { upper:-1, lower:-1 }
  const parsed = files.map(scanRole)
  const roles = parsed.map(scan => scan?.role)
  const usable = files.map((_,i) => i).filter(i => roles[i] !== 'bite')
  if (usable.length === 1) {
    const i = usable[0], role = roles[i]
    if (role === 'upper' || role === 'lower') result[role] = i
    else if (tooth) result[tooth < 30 ? 'upper' : 'lower'] = i
  } else if (usable.length === 2) {
    const u = roles.indexOf('upper'), l = roles.indexOf('lower')
    if (scanDirectory(files[usable[0]]) !== scanDirectory(files[usable[1]])) return result
    if (u >= 0 && l >= 0) return parsed[u]?.group === parsed[l]?.group ? { upper:u, lower:l } : result
    if (files.length === 2 && Array.isArray(preflight) && preflight.length === 2) {
      for (const {arch,index} of matchArches(preflight.map(s => s.bounds ?? []),'upper')) {
        if (roles[index] && roles[index] !== arch) return { upper:-1, lower:-1 }
        result[arch] = index
      }
    }
  }
  return result
}

export function assignScan(current: Assignment, arch: Arch, index: number): Assignment {
  const other = arch === 'upper' ? 'lower' : 'upper'
  return { ...current, [arch]:index,
    [other]:index >= 0 && current[other] === index ? current[arch] : current[other] }
}
