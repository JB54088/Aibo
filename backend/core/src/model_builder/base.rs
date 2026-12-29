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

fn area2(poly: &[DVec2]) -> f64 {
    (0..poly.len())
        .map(|i| poly[i].perp_dot(poly[(i + 1) % poly.len()]))
        .sum()
}

fn open_arch(poly: &[DVec2]) -> bool {
    // A cheap, rotation-independent screen for a large central concavity.
    // A small fissure or wavy cut line alone should not qualify as a U.
    area2(poly).abs() < 0.80 * area2(&hull(poly.to_vec()))
}

pub(super) fn possible_bridge(pts: &[DVec3]) -> bool {
    let xy: Vec<_> = pts.iter().map(|p| p.truncate()).collect();
    xy.len() >= 64 && area2(&xy).abs() > 1800. && !open_arch(&xy)
}

// Sweep a disk along the projected loop on a 0.1 mm lattice. Positive
// offsets trace the outside, negative offsets the principal inside loop.
// This lattice never samples or modifies a vertex of the measured surface.
fn offset(poly: &[DVec2], width: f64) -> Result<Vec<DVec2>, String> {
    let err = "底座轮廓异常，请调整外扩或裁剪距离";
    if poly.len() < 3 {
        return Err(err.into());
    }
    let lower = poly.iter().copied().reduce(DVec2::min).unwrap() - DVec2::splat(width.abs() + 0.5);
    let extent =
        poly.iter().copied().reduce(DVec2::max).unwrap() - lower + DVec2::splat(width.abs() + 0.5);
    let w = (extent.x * 10.).ceil() as usize;
    let h = (extent.y * 10.).ceil() as usize;
    let mut mask = vec![false; w * h];
    let r = width.abs() * 10.;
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
    let mut best = vec![];
    let mut max_area = 0.;
    while let Some(&start) = edges.keys().next() {
        let mut ring = vec![];
        let mut a = start;
        loop {
            let pt = lower + (DVec2::new((a % w) as f64, (a / w) as f64) - 0.5) * 0.1;
            ring.push(pt);
            a = edges.remove(&a).ok_or(err)?;
            if a == start {
                break;
            }
        }
        if width > 0. {
            best = ring;
            break;
        }
        let area = -area2(&ring);
        if area > max_area {
            ring.reverse();
            best = ring;
            max_area = area;
        }
    }
    if best.len() < 10 {
        return Err(err.into());
    }
    Ok(best)
}

fn outline(pts: &[DVec3], cfg: &Settings) -> Result<Vec<DVec3>, String> {
    let mut poly: Vec<_> = pts.iter().map(|p| p.truncate()).collect();
    if cfg.plate {
        poly = hull(poly)
    }
    let ring = offset(&poly, cfg.outset)?
        .into_iter()
        .map(|p| p.extend(cfg.thickness))
        .collect();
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

// Resample in physical arc length before filtering. Index-based smoothing
// otherwise leaves ridges in regions where the scanner oversampled the rim.
fn resample(poly: &[DVec2], step: f64) -> Vec<DVec3> {
    let length: f64 = (0..poly.len())
        .map(|i| poly[i].distance(poly[(i + 1) % poly.len()]))
        .sum();
    let count = ((length / step).ceil() as usize).max(3);
    let mut samples = Vec::with_capacity(count);
    let mut cursor = 0.;
    for (i, &a) in poly.iter().enumerate() {
        let b = poly[(i + 1) % poly.len()];
        let span = a.distance(b);
        while samples.len() < count {
            let t = length * samples.len() as f64 / count as f64;
            if t >= cursor + span {
                break;
            }
            samples.push(a.lerp(b, (t - cursor) / span).extend(0.));
        }
        cursor += span;
    }
    samples
}

// Rounding can move a tight distal corner inside the join. Redistribute
// the required support over a short arc instead of keeping a pointed spur.
// The CDT and the full 3D intersection audit remain authoritative.
fn support(path: &mut [DVec3], xy: &[DVec2], scale: f64) {
    let n = path.len();
    let normals: Vec<_> = (0..n)
        .map(|i| {
            let t = path[(i + 1) % n] - path[(i + n - 1) % n];
            DVec3::new(t.y, -t.x, 0.).normalize_or_zero()
        })
        .collect();
    let mut lift = vec![0f64; n];
    for &p in xy {
        let (i, _) = path
            .iter()
            .enumerate()
            .map(|(i, v)| (i, v.truncate().distance_squared(p)))
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap();
        let delta = (p.extend(0.) - path[i]).dot(normals[i]) + 0.22 * scale;
        if delta <= 0. {
            continue;
        }
        for k in 0..=12 {
            let w = (1. - (k as f64 / 12.).powi(2)).powi(2);
            for j in [(i + k) % n, (i + n - k % n) % n] {
                lift[j] = lift[j].max(delta.min(1.5 * scale) * w);
            }
        }
    }
    for i in 0..n {
        path[i] += normals[i] * lift[i];
    }
}

// A rolling disk closes narrow buccal slots without convexifying the arch.
// The return stroke removes the closing radius, leaving only the allowance
// for rounding the new wall. The original join is a fixed CDT constraint.
fn rounded(m: &mut TriMesh, join: &[u32]) -> Result<&'static str, String> {
    let pts: Vec<_> = join.iter().map(|&i| m.positions[i as usize]).collect();
    let xy: Vec<_> = pts.iter().map(|p| p.truncate()).collect();
    let span = xy.iter().copied().reduce(DVec2::max).unwrap()
        - xy.iter().copied().reduce(DVec2::min).unwrap();
    let scale = (span.max_element() / 50.).clamp(0.4, 1.);
    let reach = 2.5 * scale;
    let grown = offset(&xy, reach + 0.95 * scale)?;
    let closed = offset(&grown, -reach)?;
    let samples = resample(&closed, 0.25 * scale);
    // Uniform sampling makes the variance of a [1 2 1]/4 pass equal to
    // half the squared pitch. Prefer the wider 1.5 mm filter. A tight
    // distal termination can require a smaller kernel to cover the seam.
    let start = m.positions.len();
    let faces = m.triangles.len();
    let floor = pts.iter().map(|p| p.z).fold(f64::INFINITY, f64::min);
    let raw_area = area2(&xy);
    let keep_open = open_arch(&xy);
    for steps in [72, 18] {
        let mut path = smooth(samples.clone(), steps);
        support(&mut path, &xy, scale);
        let projected: Vec<_> = path.iter().map(|p| p.truncate()).collect();
        let area = area2(&projected);
        let is_arch = open_arch(&projected);
        // Refuse to bridge a central opening or amputate a distal branch.
        if area < raw_area || area > raw_area * 1.35 || (keep_open && !is_arch) {
            continue;
        }
        for level in [false, true] {
            m.positions.truncate(start);
            m.triangles.truncate(faces);
            let upper = if level {
                // A rolled-under rim can block a sloping transition. Move
                // the blend below the lowest point of the original seam.
                let edge: Vec<_> = xy.iter().map(|p| p.extend(floor - 0.05)).collect();
                let ids = ring(m, &edge);
                stitch(m, join, &ids);
                ids
            } else {
                join.to_vec()
            };
            for v in &mut path {
                let p = v.truncate();
                // The lower envelope of cones follows the gingival wave
                // but limits the rate of change along the top of the wall.
                v.z = if level {
                    floor - 0.35
                } else {
                    pts.iter()
                        .map(|q| q.z + 0.55 * p.distance(q.truncate()))
                        .fold(f64::INFINITY, f64::min)
                        - 0.95
                };
            }
            let collar = ring(m, &path);
            if cap(m, &collar, &upper).is_err() {
                break;
            }
            for v in &mut path {
                v.z = 0.;
            }
            let bottom = ring(m, &path);
            stitch(m, &collar, &bottom);
            cap(m, &bottom, &[])?;
            if super::audit(m).is_ok() {
                return Ok(if is_arch { "arch" } else { "smooth" });
            }
        }
    }
    Err("圆滑轮廓无法覆盖整个肩部".into())
}

pub(super) fn finish(
    m: &mut TriMesh,
    join: &[u32],
    cfg: &Settings,
) -> Result<&'static str, String> {
    if cfg.flush && !cfg.plate {
        let vertices = m.positions.len();
        let faces = m.triangles.len();
        if let Ok(style) = rounded(m, join) {
            return Ok(style);
        }
        m.positions.truncate(vertices);
        m.triangles.truncate(faces);
    }
    direct(m, join, cfg)?;
    super::audit(m)?;
    Ok(if cfg.flush {
        "direct"
    } else if cfg.plate {
        "plate"
    } else {
        "flange"
    })
}

fn direct(m: &mut TriMesh, join: &[u32], cfg: &Settings) -> Result<(), String> {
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
