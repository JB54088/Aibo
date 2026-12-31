type Role = 'upper' | 'lower' | 'bite'

// Use scanner suffixes as hints only. Keep the directory, case prefix and
// format in the grouping key so folder imports cannot mix unrelated scans.
export function scanDirectory(file: File) {
  const path = file.webkitRelativePath || ''
  return path.slice(0, path.lastIndexOf('/') + 1)
}

export function scanRole(file: File) {
  const m = /^(.*?)(upper[-_ .]?jaw|lower[-_ .]?jaw|total[-_ .]?jaw|上颌|下颌|咬合|(?:^|[-_ .])(?:upper|lower|maxilla|maxillary|mandible|mandibular|bite|occlusion))([_ -]?\d*)\.(ply|stl|obj)$/i.exec(file.name)
  if (!m) return
  const suffix = m[2].toLowerCase().replace(/[-_ .]/g,'')
  const role: Role = /^(upper|upperjaw|maxilla|maxillary|上颌)$/.test(suffix) ? 'upper'
    : /^(lower|lowerjaw|mandible|mandibular|下颌)$/.test(suffix) ? 'lower' : 'bite'
  return {role, group: scanDirectory(file) + m[1].replace(/[-_ .]+$/, '') + '.' + m[4].toLowerCase()}
}

export function selectJawScans(files: File[]) {
  const parsed = files.map(scanRole)
  const roles = parsed.map(match => match?.role)
  const bites = files.filter((_, i) => roles[i] === 'bite')
  if (bites.length && files.length === bites.length + 2 &&
    roles.includes('upper') && roles.includes('lower') &&
    parsed.every(match => match && match.group === parsed[0]?.group)) {
    return { scans: files.filter(file => !bites.includes(file)), bites }
  }
  return { scans: files, bites: [] }
}

// A CAD project may contain its own tooth scan alongside the patient's
// registered arches. Only recognise complete output names; a generic
// "scan.stl", "crown.stl" or any other unclassified mesh needs review.
function isCadOutput(file: File) {
  const stem = file.name.replace(/(?: \(\d+\))?\.stl$/i, '')
  if (stem === file.name) return false
  return /^牙齿[-_ .]+[1-4][1-8][-_ .]+解剖牙冠[-_ .]+(?:代型|全冠|最小厚度|牙齿扫描)$/.test(stem) ||
    /^(?:.+[-_ .])?[1-4][1-8][-_ .]+crown[-_ .]+cad$/i.test(stem) ||
    /^aier-crown-[1-4][1-8](?:-draft)?$/i.test(stem) ||
    /^Aibo-(?:upper|lower)-(?:insert|socket|solid|hollow|honeycomb)(?:-arch-only|-(?:full-)?alternative)?$/i.test(stem)
}

// Only preparation imports may set aside previous CAD results. Standalone
// printing and direct crown editing still need the original selection.
export function selectPreparationScans(files: File[]): { scans: File[]; bites: File[]; ignored: File[] } {
  const ignored: File[] = [], sources: File[] = []
  for (const file of files) (isCadOutput(file) ? ignored : sources).push(file)
  if (ignored.length) {
    const { scans, bites } = selectJawScans(sources)
    if (scans.length === 2) {
      const [a,b] = scans.map(scanRole)
      const dir = scanDirectory(scans[0])
      if (a && b && a.group === b.group && a.role !== 'bite' && b.role !== 'bite' &&
          a.role !== b.role && ignored.every(file => scanDirectory(file) === dir))
        return { scans, bites, ignored }
    }
  }
  return { ...selectJawScans(files), ignored: [] }
}

// Resolve companions before posting File objects to workers. Structured
// cloning may drop webkitRelativePath, and different folders can share names.
export function scanTexture(file: File, images: File[]) {
  const key = (file.webkitRelativePath || file.name).toLowerCase()+'.png'
  const matches = images.filter(image => (image.webkitRelativePath || image.name).toLowerCase() === key)
  return matches.length === 1 ? matches[0] : undefined
}

export function scanBundle(entries: File[]) {
  const models = entries.filter(f => /\.(stl|ply|obj)$/i.test(f.name))
  if (!models.length) throw Error('没有找到 STL、PLY 或 OBJ 网格，请选择口扫模型或包含模型的文件夹。')
  const xml = entries.filter(f => /\.scanInfo$/i.test(f.name))
  if (xml.length > 1) throw Error('包含多份病例记录，请一次选择一个病例。')
  const textures = new Set(models.map(f => (f.webkitRelativePath || f.name).toLowerCase()+'.png'))
  const images = entries.filter(f => /\.ply\.png$/i.test(f.name) && textures.has((f.webkitRelativePath || f.name).toLowerCase()))
  const used = [...models,...xml,...images]
  if (new Set(used.map(f => (f.webkitRelativePath || f.name)+'-'+f.size)).size !== used.length)
    throw Error('请勿重复添加相同模型')
  return { models, xml, images, skipped: entries.length-used.length }
}
