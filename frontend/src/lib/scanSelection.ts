// Only classify a complete, unambiguous scanner export. Geometry, not
// selection order or the file suffix, still determines registration.
export function selectJawScans(files: File[]) {
  const parsed = files.map(f => /^(.*?)(upperjaw|lowerjaw|totaljaw\d*)\.ply$/i.exec(f.name))
  const roles = parsed.map(match => match?.[2].toLowerCase())
  const bites = files.filter((_, i) => roles[i]?.startsWith('totaljaw'))
  if (bites.length && files.length === bites.length + 2 &&
    roles.includes('upperjaw') && roles.includes('lowerjaw') &&
    parsed.every(match => match && match[1] === parsed[0]?.[1])) {
    return { scans: files.filter(file => !bites.includes(file)), bites }
  }
  return { scans: files, bites: [] }
}
