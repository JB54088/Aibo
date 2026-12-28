type Role = 'upper' | 'lower' | 'bite'

// Use scanner suffixes as hints only. Keep the directory, case prefix and
// format in the grouping key so folder imports cannot mix unrelated scans.
export function scanDirectory(file: File) {
  const path = file.webkitRelativePath || ''
  return path.slice(0, path.lastIndexOf('/') + 1)
}

export function scanRole(file: File) {
  const m = /^(.*?)(upperjaw|lowerjaw|totaljaw|上颌|下颌|咬合|(?:^|[-_ .])(?:upper|lower|maxilla|mandible|bite|occlusion))([_ -]?\d*)\.(ply|stl|obj)$/i.exec(file.name)
  if (!m) return
  const suffix = m[2].toLowerCase().replace(/^[-_ .\/]/,'')
  const role: Role = /^(upper|upperjaw|maxilla|上颌)$/.test(suffix) ? 'upper'
    : /^(lower|lowerjaw|mandible|下颌)$/.test(suffix) ? 'lower' : 'bite'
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
