use super::Settings;
use dentcraft_mesh::TriMesh;
use glam::DVec3;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};

// Secondary automatic cut, measured below the 85th percentile in the
// fitted occlusal frame. This is independent of the print-bed rotation.
pub(super) const BAND_DEPTH: f64 = 8.5;

pub(super) struct Field {
    pub(super) distance: Vec<f64>,
    station: Vec<f64>,
    pub gingiva: Vec<f64>,
    pub handles: Vec<u32>,
    depth: Vec<f64>,
}

// Multi-source geodesic distance along the scanner's actual edges, in mm.
// Store the nearest boundary station as well, for repeatable local editing.
impl Field {
    pub fn new(m: &TriMesh, rim: &[u32]) -> Self {
        let mut distance = vec![f64::INFINITY; m.positions.len()];
        let mut station = vec![0.; distance.len()];
        let mut handles = vec![];
        if !rim.is_empty() {
            let p = |i: u32| m.positions[i as usize];
            let length: f64 = rim
                .iter()
                .enumerate()
                .map(|(i, &a)| p(a).distance(p(rim[(i + 1) % rim.len()])))
                .sum();
            let mut s = 0.;
            let mut queue = BinaryHeap::new();
            for (i, &id) in rim.iter().enumerate() {
                distance[id as usize] = 0.;
                station[id as usize] = s;
                queue.push(Reverse((0_u64, id)));
                s += 16. * p(id).distance(p(rim[(i + 1) % rim.len()])) / length;
                while (handles.len() as f64) < s && handles.len() < 16 {
                    handles.push(id)
                }
            }
            let adj = m.vertex_adjacency();
            while let Some(Reverse((bits, id))) = queue.pop() {
                let d = f64::from_bits(bits);
                if d > distance[id as usize] || d > 6.1 {
                    continue;
                }
                for &j in adj.neighbors(id) {
                    let nd = d + p(id).distance(p(j));
                    if nd < distance[j as usize] {
                        distance[j as usize] = nd;
                        station[j as usize] = station[id as usize];
                        queue.push(Reverse((nd.to_bits(), j)));
                    }
                }
            }
        }
        // The scan fringe may end on distal cusps. In the fitted jaw frame
        // taper automatic trimming over 1.5 mm and retain the high envelope.
        // Keep this mask fixed when the user subsequently rotates the base.
        let mut heights: Vec<_> = m.positions.iter().map(|p| p.z).collect();
        let k = heights.len() * 85 / 100;
        let guard = *heights.select_nth_unstable_by(k, f64::total_cmp).1;
        let shallow = m.bounds().unwrap().size().z < 4.;
        let gingiva = m
            .positions
            .iter()
            .map(|p| {
                if shallow {
                    return 1.;
                }
                let t = ((guard - p.z) / 1.5).clamp(0., 1.);
                t * t * (3. - 2. * t)
            })
            .collect();
        Self {
            depth: m.positions.iter().map(|p| guard - p.z).collect(),
            gingiva,
            distance,
            station,
            handles,
        }
    }

    // Keep at least the original 8.5 mm envelope and leave every opening
    // entirely below the cut. A distant defect must never inherit the
    // proximity of another loop.
    pub fn band_limit(&self, openings: &[Vec<u32>]) -> Option<f64> {
        let mut limit = self.depth.iter().copied().fold(0., f64::max);
        for opening in openings {
            if !opening.iter().any(|&i| self.distance[i as usize] <= 2.) {
                return None;
            }
            for &i in opening {
                limit = limit.min(self.depth[i as usize]);
            }
        }
        (limit > BAND_DEPTH + 0.1).then_some(limit - 0.1)
    }

    pub fn cut(
        &self,
        m: &mut TriMesh,
        cfg: &Settings,
        relief: &[f64],
        band: Option<f64>,
    ) -> Result<(), String> {
        let closed = self.handles.is_empty();
        let bottom = m.bounds().unwrap().min.z;
        if closed && cfg.trim < 0.05 {
            return Err("封闭模型需指定至少 0.05 mm 的水平裁剪量".into());
        }
        let mut f: Vec<f64> = m
            .positions
            .iter()
            .enumerate()
            .map(|(i, p)| {
                if closed {
                    return p.z - bottom - cfg.trim;
                }
                let s = self.station[i];
                let k = s.floor() as usize;
                let u = s.fract();
                let trim =
                    cfg.trim + cfg.profile[k % 16] * (1. - u) + cfg.profile[(k + 1) % 16] * u;
                let weight = if cfg.automatic { self.gingiva[i] } else { 1. };
                let edge = self.distance[i].min(7.) - weight * (trim + relief[i]).clamp(0., 6.);
                band.map_or(edge, |depth| edge.min(depth - self.depth[i]))
            })
            .collect();
        if f.iter().all(|&d| d >= 0.) {
            return Ok(());
        }
        // Snap extreme near-endpoint cuts to that endpoint to avoid slivers.
        for d in &mut f {
            if d.abs() < 0.0001 {
                *d = 0.
            }
        }
        if band.is_some() {
            preserve_high_rim(m, &self.gingiva, &mut f);
        }
        clip(m, &f)
    }
}

/// Clip a scalar field with a single shared vertex for each crossing edge.
pub(super) fn clip(m: &mut TriMesh, f: &[f64]) -> Result<(), String> {
    let mut out = Vec::with_capacity(m.triangles.len());
    let mut crossings = HashMap::new();
    for &face in &m.triangles {
        if face.iter().all(|&i| f[i as usize] >= 0.) {
            out.push(face);
            continue;
        }
        let mut poly = [0; 4];
        let mut len = 0;
        for k in 0..3 {
            let (a, b) = (face[k], face[(k + 1) % 3]);
            let (x, y) = (f[a as usize], f[b as usize]);
            if x >= 0. {
                poly[len] = a;
                len += 1
            }
            if x * y < 0. {
                poly[len] = *crossings.entry((a.min(b), a.max(b))).or_insert_with(|| {
                    let p = m.positions[a as usize].lerp(m.positions[b as usize], x / (x - y));
                    m.positions.push(p);
                    (m.positions.len() - 1) as u32
                });
                len += 1;
            }
        }
        for j in 2..len {
            out.push([poly[0], poly[j - 1], poly[j]])
        }
    }
    if out.len() < 4 {
        return Err("裁剪后没有足够的扫描表面，请减小裁剪量".into());
    }
    m.triangles = out;
    m.remove_unreferenced_vertices();
    Ok(())
}

// A protected vertex exactly on the cut can still be lost when every
// incident triangle clips down to a line or a point. Preserve its one-ring
// support in the transition zone without moving any scan vertex.
fn preserve_high_rim(m: &TriMesh, gingiva: &[f64], f: &mut [f64]) {
    let mut unsupported: Vec<_> = gingiva
        .iter()
        .zip(f.iter())
        .map(|(&w, &d)| w == 0. && d == 0.)
        .collect();
    for &t in &m.triangles {
        let d = t.map(|i| f[i as usize]);
        if d.iter().any(|&v| v > 0.) || d == [0.; 3] {
            for i in t {
                unsupported[i as usize] = false;
            }
        }
    }
    for &t in &m.triangles {
        if t.iter().any(|&v| unsupported[v as usize]) && t.iter().all(|&v| gingiva[v as usize] < 1.)
        {
            for i in t {
                f[i as usize] = f[i as usize].max(0.);
            }
        }
    }
}

pub(super) fn smooth(mut points: Vec<DVec3>, steps: usize) -> Vec<DVec3> {
    let n = points.len();
    let mut buffer = points.clone();
    for _ in 0..steps {
        for i in 0..n {
            buffer[i] = points[i] * 0.5 + (points[(i + 1) % n] + points[(i + n - 1) % n]) * 0.25
        }
        std::mem::swap(&mut points, &mut buffer);
    }
    points
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn high_rim_keeps_triangle_support_without_expanding_across_a_deep_gap() {
        let m = TriMesh::new(vec![DVec3::ZERO; 7], vec![[0, 1, 2], [2, 1, 3], [4, 5, 6]]);
        let mut f = [0., 0., -0.01, 0.2, 0., 0., -1.];
        preserve_high_rim(&m, &[0., 0., 0.1, 0., 0., 0., 1.], &mut f);
        assert_eq!(f, [0., 0., 0., 0.2, 0., 0., -1.]);
    }
}
