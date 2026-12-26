use super::{Settings, trim::smooth};
use dentcraft_mesh::TriMesh;
use glam::{DVec2, DVec3};
use spade::{ConstrainedDelaunayTriangulation, HasPosition, Point2, Triangulation};
use std::collections::BTreeMap;

fn hull(mut v: Vec<DVec2>) -> Vec<DVec2> {
    v.sort_by(|a, b| a.x.total_cmp(&b.x).then(a.y.total_cmp(&b.y)));
    let mut out: Vec<DVec2> = Vec::new();
    for _ in 0..2 {
        let start = out.len();
        for &p in &v {
            while out.len() >= start + 2 {
                let b = out[out.len() - 1];
                if (b - out[out.len() - 2]).perp_dot(p - b) > 0. {
                    break;
                }
                out.pop();
            }
            out.push(p);
        }
        out.pop();
        v.reverse();
    }
    out
}

// Disk dilation of the outline on a 0.1 mm lattice. Only the new flange
// uses this lattice. Trace its external contour, discarding the inner ring.
fn outline(pts: &[DVec3], cfg: &Settings) -> Result<Vec<DVec3>, String> {
    let mut poly: Vec<_> = pts.iter().map(|p| p.truncate()).collect();
    if cfg.plate {
        poly = hull(poly)
    }
    let err = "底座轮廓异常，请调整外扩或裁剪距离";
    if poly.len() < 3 {
        return Err(err.into());
    }
    let lower = poly.iter().copied().reduce(DVec2::min).unwrap() - DVec2::splat(cfg.outset + 0.5);
    let extent =
        poly.iter().copied().reduce(DVec2::max).unwrap() - lower + DVec2::splat(cfg.outset + 0.5);
    let w = (extent.x * 10.).ceil() as usize;
    let h = (extent.y * 10.).ceil() as usize;
    let mut mask = vec![false; w * h];
    let r = cfg.outset * 10.;
    for i in 0..poly.len() {
        let a = (poly[i] - lower) * 10.;
        let b = (poly[(i + 1) % poly.len()] - lower) * 10.;
        let count = (a.distance(b) * 1.5).ceil().max(1.) as usize;
        for j in 0..count {
            let p = a.lerp(b, j as f64 / count as f64);
            for y in (p.y - r).ceil() as usize..=(p.y + r).floor() as usize {
                let d = (r * r - (y as f64 - p.y).powi(2)).max(0.).sqrt();
                let x0 = (p.x - d).ceil() as usize;
                let x1 = (p.x + d).floor() as usize;
                if x0 <= x1 {
                    mask[y * w + x0..=y * w + x1].fill(true)
                }
            }
        }
    }
    let mut edges = BTreeMap::new();
    for (i, &on) in mask.iter().enumerate() {
        if !on {
            continue;
        }
        for (nb, a, b) in [
            (i - w, i, i + 1),
            (i + 1, i + 1, i + 1 + w),
            (i + w, i + w + 1, i + w),
            (i - 1, i + w, i),
        ] {
            if !mask[nb] {
                edges.insert(a, b);
            }
        }
    }
    let mut ring = vec![];
    let start = *edges.keys().next().ok_or(err)?;
    let mut a = start;
    loop {
        let pt = lower + (DVec2::new((a % w) as f64, (a / w) as f64) - 0.5) * 0.1;
        ring.push(pt.extend(cfg.thickness));
        a = edges.remove(&a).ok_or(err)?;
        if a == start {
            break;
        }
    }
    if ring.len() < 10 {
        return Err(err.into());
    }
    Ok(smooth(ring, 12).into_iter().step_by(2).collect())
}

#[derive(Copy, Clone)]
struct Vertex {
    point: Point2<f64>,
    id: u32,
}
impl HasPosition for Vertex {
    type Scalar = f64;
    fn position(&self) -> Point2<f64> {
        self.point
    }
}

fn inside(m: &TriMesh, loop_ids: &[u32], p: DVec2) -> bool {
    let mut yes = false;
    for (i, &v) in loop_ids.iter().enumerate() {
        let a = m.positions[v as usize];
        let b = m.positions[loop_ids[(i + 1) % loop_ids.len()] as usize];
        if (a.y > p.y) != (b.y > p.y) && p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y) {
            yes = !yes
        }
    }
    yes
}

fn cap(m: &mut TriMesh, outer: &[u32], inner: &[u32]) -> Result<(), String> {
    let mut vertices = vec![];
    let mut edges = vec![];
    for ring in [outer, inner] {
        let first = vertices.len();
        for (i, &id) in ring.iter().enumerate() {
            let v = m.positions[id as usize];
            vertices.push(Vertex {
                point: Point2::new(v.x, v.y),
                id,
            });
            edges.push([first + i, first + (i + 1) % ring.len()]);
        }
    }
    let err = "投影轮廓交叉，请调整裁剪线或就位角度";
    let mut conflict = false;
    let cdt =
        ConstrainedDelaunayTriangulation::<Vertex>::try_bulk_load_cdt(vertices, edges, |_| {
            conflict = true
        })
        .map_err(|_| err)?;
    if conflict || cdt.num_vertices() != outer.len() + inner.len() {
        return Err(err.into());
    }
    for face in cdt.inner_faces() {
        let mut ids = face.vertices().map(|v| v.data().id);
        let center = ids
            .iter()
            .map(|&id| m.positions[id as usize].truncate())
            .sum::<DVec2>()
            / 3.;
        if inside(m, outer, center) && !inside(m, inner, center) {
            if inner.is_empty() {
                ids.swap(1, 2)
            }
            m.triangles.push(ids);
        }
    }
    Ok(())
}

// The scan rim stays fixed. A short outward transition gives steep distal
// edges room to turn before the wall descends vertically to the print bed.
pub(super) fn shoulder(points: &[DVec3], band: bool, short: bool) -> Vec<DVec3> {
    let n = points.len();
    if short && n >= 64 {
        let mut join = smooth(points.to_vec(), 32);
        let guide = smooth(points.to_vec(), 120);
        for (i, p) in join.iter_mut().enumerate() {
            let t = guide[(i + 3) % n] - guide[(i + n - 3) % n];
            *p += DVec3::new(t.y, -t.x, 0.).normalize_or_zero() * 0.10;
            p.z -= 0.18;
        }
        join
    } else {
        let steps = if n < 64 {
            0
        } else if band {
            32
        } else {
            18
        };
        let mut join = smooth(points.to_vec(), steps);
        for p in &mut join {
            p.z -= 0.65;
        }
        join
    }
}

pub(super) fn ring(m: &mut TriMesh, points: &[DVec3]) -> Vec<u32> {
    let start = m.positions.len() as u32;
    m.positions
        .extend(points.iter().map(|p| p.as_vec3().as_dvec3()));
    (start..m.positions.len() as u32).collect()
}

pub(super) fn stitch(m: &mut TriMesh, top: &[u32], bottom: &[u32]) {
    for i in 0..top.len() {
        let j = (i + 1) % top.len();
        let (a, b, c, d) = (top[i], top[j], bottom[i], bottom[j]);
        let length =
            |a: u32, b: u32| m.positions[a as usize].distance_squared(m.positions[b as usize]);
        if length(b, c) < length(a, d) {
            m.triangles.extend([[b, a, c], [b, c, d]])
        } else {
            m.triangles.extend([[b, a, d], [a, c, d]])
        }
    }
}

pub(super) fn finish(m: &mut TriMesh, join: &[u32], cfg: &Settings) -> Result<(), String> {
    let pts: Vec<_> = join
        .iter()
        .map(|&i| m.positions[i as usize].truncate().extend(cfg.skirt_floor()))
        .collect();
    let foot = ring(m, &pts);
    stitch(m, join, &foot);
    if cfg.flush {
        return cap(m, &foot, &[]);
    }
    let mut poly = outline(&pts, cfg)?;
    let flange = ring(m, &poly);
    cap(m, &flange, &foot)?;
    for v in &mut poly {
        v.z = 0.
    }
    let bottom = ring(m, &poly);
    stitch(m, &flange, &bottom);
    cap(m, &bottom, &[])
}
