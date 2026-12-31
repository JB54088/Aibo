import type { ScanColorRequest, ScanColorReply } from '../features/cases/scanCase'
import { colorMapper, readAppearance } from '../features/cases/scanAppearance'

self.onmessage = async ({ data:{ files, positions } }: MessageEvent<ScanColorRequest>) => {
  const warnings: string[] = []
  const kinds = new Set<string>()
  let offset = 0, colors: Float32Array | undefined, colored = 0
  for (const [i,{ file, texture, vertexCount }] of files.entries()) {
    const end = offset + 3*vertexCount
    if (/\.ply$/i.test(file.name)) {
      try {
        const { cloud, warning } = await readAppearance(new Uint8Array(await file.arrayBuffer()),texture)
        if (warning) warnings.push('第 '+(i+1)+' 份口扫'+warning)
        if (cloud) {
          const values = colorMapper(cloud)(positions.subarray(offset,end))
          if (!values) throw Error()
          colors ??= new Float32Array(positions.length).fill(0.5)
          colors.set(values,offset)
          kinds.add(cloud.kind)
          colored++
        }
      } catch {
        warnings.push('第 '+(i+1)+' 份口扫颜色与网格不匹配')
      }
    }
    offset = end
  }
  if (offset !== positions.length) {
    colors = undefined
    warnings.push('合并后的颜色与网格不匹配')
  }
  const label = colors ? '口扫原色 · '+[...kinds].join(' + ')+' · '+colored+'/'+files.length+' 份' : undefined
  const warning = warnings.length ? warnings.join('，')+'，对应网格使用单色显示。' : undefined
  self.postMessage({ colors, label, warning } satisfies ScanColorReply,{ transfer:colors ? [colors.buffer] : [] })
}
