use super::Settings;
use dentcraft_mesh::TriMesh;
use glam::DVec3;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};

pub(super) struct Field {
    distance: Vec<f64>,
    station: Vec<f64>,
    pub gingiva: Vec<f64>,
    pub handles: Vec<u32>,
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
            gingiva,
            distance,
            station,
            handles,
        }
    }

    pub fn cut(&self, m: &mut TriMesh, cfg: &Settings, relief: &[f64]) -> Result<(), String> {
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
                self.distance[i].min(7.) - weight * (trim + relief[i]).clamp(0., 6.)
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
