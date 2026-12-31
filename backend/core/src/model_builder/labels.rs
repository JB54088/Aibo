//! Registration and gingival trimming for complete, labelled arch scans.
//! The input files are read-only. Distances control clipping, never vertex motion.
use super::{ModelBuilder, Settings, trim};
use dentcraft_mesh::TriMesh;
use glam::DVec3;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap, HashSet};
use wasm_bindgen::prelude::*;

pub(super) struct DentalField {
    pub teeth: usize,
    pub count: usize,
    fixed: Vec<bool>,
    guarded: Vec<f64>,
    dental: Vec<f64>,
}

#[wasm_bindgen]
impl ModelBuilder {
    /// Label coordinates are in the source PLY frame. Each end counts vertices.
    pub fn bind_teeth(&mut self, points: &[f32], ends: &[u32]) -> Result<(), JsValue> {
        self.result = None;
        self.labels = None;
        self.labels = Some(DentalField::register(self, points, ends).map_err(JsValue::from_str)?);
        Ok(())
    }
}

impl DentalField {
    fn register(b: &ModelBuilder, points: &[f32], ends: &[u32]) -> Result<Self, &'static str> {
        let m = &b.source;
        if !(12..=16).contains(&ends.len())
            || points.len() % 3 != 0
            || ends.last().copied().map(|n| n as usize) != Some(points.len() / 3)
            || points.len() / 3 > 4 * m.vertex_count()
            || points.iter().any(|v| !v.is_finite())
        {
            return Err("分牙标注数量或坐标无效");
        }
        // Restore the pre-repair coordinate for the few vertices relocated by
        // the bounded fold repair. Their indices survive the PCA transform.
        let mut raw: Vec<_> = m
            .positions
            .iter()
            .map(|p| b.frame_to_scan.transform_point3(*p))
            .collect();
        for &(i, original) in &b.pre_repair {
            raw[i] = original;
        }
        let key = |p: DVec3| p.to_array().map(|x| (x * 1000.).round() as i64);
        let mut ids = HashMap::with_capacity(raw.len());
        for (i, &p) in raw.iter().enumerate() {
            // The label buffer is f32, even when the source PLY uses doubles.
            // Quantize both sides at the same precision before bucket lookup.
            // Keep raw[i] at full precision for the distance check below.
            ids.entry(key(p.as_vec3().as_dvec3()))
                .or_insert_with(Vec::new)
                .push(i);
        }
        let mut fixed = vec![false; raw.len()];
        let mut start = 0;
        for &end in ends {
            let end = end as usize;
            if end < start + 12 || end > points.len() / 3 {
                return Err("分牙表面不完整");
            }
            let mut unique = HashSet::new();
            for xyz in points[3 * start..3 * end].chunks_exact(3) {
                let p = glam::Vec3::from_slice(xyz).as_dvec3();
                let i = ids
                    .get(&key(p))
                    .and_then(|indices| {
                        indices.iter().copied().min_by(|&i, &j| {
                            p.distance_squared(raw[i])
                                .total_cmp(&p.distance_squared(raw[j]))
                        })
                    })
                    .filter(|&i| p.distance_squared(raw[i]) <= 1e-6)
                    .ok_or("分牙与当前口扫顶点未配准")?;
                unique.insert(i);
            }
            if unique.len() < 12 || unique.iter().all(|&i| fixed[i]) {
                return Err("分牙标签重复或有效点不足");
            }
            for i in unique {
                fixed[i] = true;
            }
            start = end;
        }
        let high: Vec<_> = fixed
            .iter()
            .zip(&b.field.gingiva)
            .map(|(&a, &g)| a || g == 0.)
            .collect();
        Ok(Self {
            teeth: ends.len(),
            count: start,
            guarded: distances(m, &high),
            dental: distances(m, &fixed),
            fixed,
        })
    }

    /// Check the full original support, including any floating component
    /// dropped by rim repair. No tolerance-based nearest point substitution.
    pub fn verify(
        &self,
        original: &TriMesh,
        cut: &TriMesh,
        gingiva: &[f64],
    ) -> Result<usize, String> {
        let bits = |p: &DVec3| p.to_array().map(f64::to_bits);
        let kept: HashSet<_> = cut.positions.iter().map(bits).collect();
        if original
            .positions
            .iter()
            .zip(&self.fixed)
            .any(|(p, &locked)| locked && !kept.contains(&bits(p)))
        {
            return Err("裁剪触及已标记牙面，请恢复自动裁剪或减小裁剪量".into());
        }
        // Some distal folds extend above the height-only protection band.
        // Count them from the finished cut, not from a clipping prediction.
        Ok(original
            .positions
            .iter()
            .zip(gingiva)
            .filter(|&(p, &weight)| weight == 0. && !kept.contains(&bits(p)))
            .count())
    }

    pub fn clip(&self, b: &ModelBuilder, m: &mut TriMesh, mode: Guided) -> Result<(), String> {
        let field: Vec<_> = match mode {
            Guided::Rim(scale) => self
                .guarded
                .iter()
                .zip(&b.field.distance)
                .map(|(&d, &edge)| 5f64.min(edge / scale + 0.10) - d)
                .collect(),
            Guided::Arch => {
                // The distal tissue may rise above the occlusal plane.
                // Follow the labelled arch with a narrower distal cuff.
                let max = b.source.bounds().ok_or("未取得牙弓范围")?.max;
                self.dental
                    .iter()
                    .zip(&b.source.positions)
                    .map(|(&d, p)| {
                        let high = ((p.z - max.z + 10.) / 4.).clamp(0., 1.);
                        let distal = ((p.y - max.y + 16.) / 6.).clamp(0., 1.);
                        3. - 1.5 * high.max(distal) - d
                    })
                    .collect()
            }
        };
        trim::clip(m, &field)
    }
}

#[derive(Clone, Copy)]
pub(super) enum Guided {
    Rim(f64),
    Arch,
}
impl Guided {
    pub fn width(self) -> f64 {
        match self {
            Self::Rim(_) => 5.,
            Self::Arch => 3.,
        }
    }
}

fn distances(m: &TriMesh, fixed: &[bool]) -> Vec<f64> {
    let adj = m.vertex_adjacency();
    let mut d = vec![f64::INFINITY; fixed.len()];
    let mut heap = BinaryHeap::new();
    for (i, &seed) in fixed.iter().enumerate() {
        if seed {
            d[i] = 0.;
            heap.push(Reverse((0_u64, i as u32)));
        }
    }
    while let Some(Reverse((bits, i))) = heap.pop() {
        let s = f64::from_bits(bits);
        if s > d[i as usize] {
            continue;
        }
        for &j in adj.neighbors(i) {
            let k = j as usize;
            let t = s + m.positions[i as usize].distance(m.positions[k]);
            if t < d[k] {
                d[k] = t;
                heap.push(Reverse((t.to_bits(), j)));
            }
        }
    }
    // Smooth only the cutting field to avoid saw-tooth seams on irregular meshes.
    let mut next = d.clone();
    for _ in 0..10 {
        for i in 0..d.len() {
            if fixed[i] {
                continue;
            }
            let row = adj.neighbors(i as u32);
            next[i] =
                0.5 * (d[i] + row.iter().map(|&j| d[j as usize]).sum::<f64>() / row.len() as f64);
        }
        std::mem::swap(&mut next, &mut d);
    }
    d
}

pub(super) fn flank(
    m: &mut TriMesh,
    rim: &[u32],
    points: &[DVec3],
    cfg: &Settings,
) -> Result<&'static str, String> {
    let n = points.len();
    if n < 64 || n > 30000 {
        return Err("分牙外缘采样密度不适用".into());
    }
    let guide = trim::smooth(points.to_vec(), 360);
    let mut join = trim::smooth(points.to_vec(), 120);
    for (i, p) in join.iter_mut().enumerate() {
        let t = guide[(i + 6) % n] - guide[(i + n - 6) % n];
        *p += DVec3::new(t.y, -t.x, 0.).normalize_or_zero() * 0.8;
    }
    let shoulder = super::base::ring(m, &trim::smooth(join, 120));
    super::base::stitch(m, rim, &shoulder);
    super::base::finish(m, &shoulder, cfg)
}
