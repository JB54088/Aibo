//! An independent, open reference cap for visualisation and section probes.
//! Intersect rays through the die with the zero of
//! distance(p, intaglio) - zoned_wall(closest_contact, outward_direction).
//! The actual outer crown never enters this calculation. No vertex of the
//! intaglio or the prescribed margin is edited, copied into the export or moved.
use super::{CrownEditor, DVec3, TriMesh, slice_segments};
use crate::api::{BuildParams, ShellGuard};
use std::f64::consts::{FRAC_PI_2, TAU};
use wasm_bindgen::prelude::*;

const PITCH: f64 = 0.135;
const ROOT_EPS: f64 = 0.0001;
type Failure = &'static str;
const PARTITION: Failure = "当前模型缺少可信的内冠分区或边缘线，无法计算最小厚度参考面";
const RANGE: Failure = "内壁或边缘线不适合构造连续最小厚度参考面，请核对边缘线与就位方向";
const DISTANCE: Failure = "最小厚度参考面求解失败，请核对内壁形态与厚度参数";

#[wasm_bindgen]
pub struct MinimumShell {
    cap: TriMesh,
    inner: TriMesh,
    margin: Vec<DVec3>,
    params: BuildParams,
    max_error: f64,
    rms_error: f64,
    errors: Vec<f32>,
    warning: String,
}

fn xyz(points: &[DVec3]) -> Vec<f32> {
    points.iter().flat_map(|p| p.as_vec3().to_array()).collect()
}

#[wasm_bindgen]
impl MinimumShell {
    pub fn positions(&self) -> Vec<f32> {
        xyz(&self.cap.positions)
    }
    pub fn normals(&self) -> Vec<f32> {
        xyz(&self.cap.vertex_normals())
    }
    pub fn indices(&self) -> Vec<u32> {
        self.cap.triangles.as_flattened().to_vec()
    }
    pub fn margin_points(&self) -> Vec<f32> {
        xyz(&self.margin)
    }
    pub fn warning(&self) -> String {
        self.warning.clone()
    }
    /// One sampled residual (mm) per triangle, in indices() order.
    pub fn face_errors(&self) -> Vec<f32> {
        self.errors.clone()
    }
    /// Largest absolute distance residual among verified vertices and face samples.
    #[wasm_bindgen(getter)]
    pub fn max_error(&self) -> f64 {
        self.max_error
    }
    #[wasm_bindgen(getter)]
    pub fn rms_error(&self) -> f64 {
        self.rms_error
    }
    #[wasm_bindgen(getter)]
    pub fn min_wall(&self) -> f64 {
        self.params.min_wall
    }
    #[wasm_bindgen(getter)]
    pub fn min_occlusal(&self) -> f64 {
        self.params.min_occlusal
    }
    #[wasm_bindgen(getter)]
    pub fn margin_thickness(&self) -> f64 {
        self.params.margin_thickness
    }
    pub fn slice(&self, ox: f64, oy: f64, oz: f64, nx: f64, ny: f64, nz: f64) -> Vec<f32> {
        slice_segments(&self.cap, DVec3::new(ox, oy, oz), DVec3::new(nx, ny, nz))
    }
    pub fn slice_inner(&self, ox: f64, oy: f64, oz: f64, nx: f64, ny: f64, nz: f64) -> Vec<f32> {
        slice_segments(&self.inner, DVec3::new(ox, oy, oz), DVec3::new(nx, ny, nz))
    }
}

#[wasm_bindgen]
impl CrownEditor {
    /// Independent of sculpting and contact edits. Rebuild after changes to
    /// the intaglio, position, partition, margin or prescribed wall parameters.
    pub fn minimum_shell(&self) -> Result<MinimumShell, JsValue> {
        self.reference_cap().map_err(JsValue::from_str)
    }
}

impl CrownEditor {
    fn reference_cap(&self) -> Result<MinimumShell, Failure> {
        if !self.original_ids || self.outer_offset == 0 {
            return Err(PARTITION);
        }
        let recovered = if self.shell.is_none() {
            self.imported_shell()
        } else {
            None
        };
        let g = self
            .shell
            .as_ref()
            .or(recovered.as_ref())
            .ok_or(PARTITION)?;
        if self.outer_offset != g.inner.vertex_count()
            || self.mesh.positions.get(..self.outer_offset) != Some(g.inner.positions.as_slice())
        {
            return Err(PARTITION);
        }
        build(g, recovered.is_some())
    }
}

struct Field<'a> {
    guard: &'a ShellGuard,
    center: DVec3,
    axis: DVec3,
    x: DVec3,
    y: DVec3,
    maximum: f64,
    radius: f64,
    highest: f64,
    estimated_axis: bool,
}

impl<'a> Field<'a> {
    fn new(g: &'a ShellGuard, recovered: bool) -> Result<Self, Failure> {
        let params = g.params;
        if g.inner.is_empty()
            || g.margin.len() < 3
            || !g.margin.iter().all(|p| p.is_finite())
            || ![
                params.min_wall,
                params.min_occlusal,
                params.margin_thickness,
                params.thickness_ramp,
            ]
            .iter()
            .all(|d| d.is_finite() && *d > 0.)
            || params.margin_thickness > params.min_wall.min(params.min_occlusal)
        {
            return Err(PARTITION);
        }
        // Legacy partitioned STLs store equal wall and occlusal targets but
        // omit their insertion vector. The wound intaglio faces point into
        // the preparation. The negative area vector estimates its coronal axis.
        let area = -(0..g.inner.triangle_count())
            .map(|i| g.inner.triangle_cross(i))
            .sum::<DVec3>();
        let coronal = area.try_normalize().ok_or(RANGE)?;
        // Drafts saved from old tagged STLs may retain a placeholder axis
        // (+Z even for upper teeth). Only equal targets are axis independent.
        let estimated_axis = recovered
            || (params.min_wall == params.min_occlusal
                && coronal.dot(g.axis) < std::f64::consts::FRAC_1_SQRT_2);
        let axis = if estimated_axis {
            coronal
        } else {
            g.axis.try_normalize().ok_or(RANGE)?
        };
        let center = g.margin.iter().sum::<DVec3>() / g.margin.len() as f64;
        let lateral = |p: DVec3| p - axis * axis.dot(p);
        let x = g
            .margin
            .iter()
            .map(|p| lateral(*p - center))
            .max_by(|a, b| a.length_squared().total_cmp(&b.length_squared()))
            .and_then(DVec3::try_normalize)
            .ok_or(RANGE)?;
        let y = axis.cross(x);
        let radius = g
            .inner
            .positions
            .iter()
            .map(|&p| p.distance(center))
            .fold(0., f64::max);
        let highest = g
            .margin
            .iter()
            .map(|p| p.dot(axis))
            .fold(f64::NEG_INFINITY, f64::max);
        if !(0.1..=40.).contains(&radius) {
            return Err(RANGE);
        }
        Ok(Self {
            guard: g,
            center,
            axis,
            x,
            y,
            maximum: params.min_wall.max(params.min_occlusal),
            radius,
            highest,
            estimated_axis,
        })
    }

    // Intersect an azimuth half-plane with the *original* margin in 3D,
    // preserving its nonplanar cervical height. Enforce a single radial hit.
    fn rim(&self, dir: DVec3) -> Result<(DVec3, f64), Failure> {
        let side = self.axis.cross(dir);
        let mut hit = None;
        let mut a = *self.guard.margin.last().unwrap() - self.center;
        for b in self.guard.margin.iter().map(|p| *p - self.center) {
            let (u, v) = (side.dot(a), side.dot(b));
            if (u > 0.) != (v > 0.) {
                let q = a.lerp(b, u / (u - v));
                let r = q.dot(dir);
                if r > 0. {
                    if r < 1e-4 || hit.is_some() {
                        return Err(RANGE);
                    }
                    hit = Some((self.center + self.axis * q.dot(self.axis), r));
                }
            }
            a = b;
        }
        hit.ok_or(RANGE)
    }

    fn sample(&self, p: DVec3, normal: Option<DVec3>) -> Result<(f64, DVec3), Failure> {
        let g = self.guard;
        let h = g.bvh.closest_point(&g.inner, p).ok_or(DISTANCE)?;
        let n = (p - h.point).normalize_or_zero();
        let target = if g.params.min_wall == g.params.min_occlusal
            && self.axis.dot(h.point) >= self.highest + g.params.thickness_ramp
        {
            g.params.min_wall
        } else {
            g.params
                .required_thickness(h.point, normal.unwrap_or(n), self.axis, &g.margin)
        };
        Ok((h.distance - target, n))
    }

    // Find the outward zero on a ray from the margin centre. Start at
    // the first die intersection seen *from outside*. The search interval
    // is bounded by the measured intaglio radius plus the largest target.
    fn root(&self, o: DVec3, dir: DVec3, rim: Option<f64>) -> Result<DVec3, Failure> {
        let mut hi = self.radius + self.maximum + o.distance(self.center) + 0.05;
        let mut lo = if let Some(r) = rim {
            r
        } else {
            let h = self
                .guard
                .bvh
                .raycast(&self.guard.inner, o + dir * hi, -dir)
                .ok_or(RANGE)?;
            hi - h.t
        };
        if lo < 0. {
            return Err(RANGE);
        }
        // An adjacent cusp can enter the clearance ball without intersecting
        // the ray itself. Beyond the ramp, trace the true distance field
        // from outside using its 1-Lipschitz bound. This stops at that cusp
        // instead of jumping through it to the die hit behind it.
        if rim.is_none()
            && self.guard.params.min_wall == self.guard.params.min_occlusal
            && self.axis.dot(o + dir * hi) > self.highest + self.guard.params.thickness_ramp
        {
            for _ in 0..24 {
                let p = o + dir * hi;
                let h = self
                    .guard
                    .bvh
                    .closest_point(&self.guard.inner, p)
                    .ok_or(DISTANCE)?;
                let step = h.distance - self.maximum;
                if step < ROOT_EPS {
                    if self.axis.dot(h.point) >= self.highest + self.guard.params.thickness_ramp {
                        return Ok(p);
                    }
                    break;
                }
                hi -= step;
                if hi <= lo + self.maximum + ROOT_EPS {
                    break;
                }
            }
        }
        let mut s = lo + self.guard.params.margin_thickness;
        for iter in 0..36 {
            let p = o + dir * s;
            let (d, n) = self.sample(p, None)?;
            if d.abs() < ROOT_EPS {
                return Ok(p);
            }
            if d > 0. {
                hi = s
            } else {
                lo = s
            }
            if hi - lo < 1e-6 {
                break;
            }
            let correction = s - d / n.dot(dir).max(0.15);
            s = if iter < 10 && correction > lo + 1e-7 && correction < hi - 1e-7 {
                correction
            } else {
                0.5 * (lo + hi)
            };
        }
        // At a shoulder two equidistant contacts can have different ramp
        // values. Localize the jump then retain the closest achievable
        // residual. The actual error is returned for the affected faces.
        if hi - lo > ROOT_EPS {
            return Err(DISTANCE);
        }
        let a = o + dir * lo;
        let b = o + dir * hi;
        Ok(
            if self.sample(a, None)?.0.abs() < self.sample(b, None)?.0.abs() {
                a
            } else {
                b
            },
        )
    }

    // At a shoulder multiple inner contacts can be equally near but have
    // different thickness targets. Optimise only that transition, accepting a
    // step if the actual one-ring residual falls without increasing its peak.
    // Preserve the rim and limit normal rotation and triangle distortion.
    fn fit_ramp(&self, cap: &mut TriMesh) -> Result<(), Failure> {
        // For different wall/occlusal targets a vertex move also changes the
        // normals (and thus the required thickness) outside its one-ring.
        if self.guard.params.min_wall != self.guard.params.min_occlusal {
            return Ok(());
        }
        let top = self.highest + self.guard.params.thickness_ramp + self.maximum;
        let mut active = vec![false; cap.vertex_count()];
        for (i, t) in cap.triangles.iter().enumerate() {
            let [a, b, c] = cap.triangle(i);
            let p = (a + b + c) / 3.;
            if self.axis.dot(p) < top && self.sample(p, None)?.0.abs() > 0.04 {
                for &v in t {
                    active[v as usize] = true;
                }
            }
        }
        for v in cap.boundary_loops().into_iter().flatten() {
            active[v as usize] = false;
        }
        let mut incident = vec![Vec::new(); cap.vertex_count()];
        for (i, t) in cap.triangles.iter().enumerate() {
            for &v in t {
                if active[v as usize] {
                    incident[v as usize].push(i);
                }
            }
        }
        for _ in 0..2 {
            for (i, faces) in incident.iter().enumerate() {
                if faces.is_empty() {
                    continue;
                }
                let p = cap.positions[i];
                let (residual, dir) = self.sample(p, None)?;
                let mut gradient = residual * dir;
                let mut best = residual * residual;
                let mut peak = residual.abs();
                let mut ring = Vec::with_capacity(faces.len());
                for &fi in faces {
                    let t = cap.triangles[fi];
                    let index = if t[0] == i as u32 {
                        0
                    } else if t[1] == i as u32 {
                        1
                    } else {
                        2
                    };
                    let b = cap.positions[t[(index + 1) % 3] as usize];
                    let c = cap.positions[t[(index + 2) % 3] as usize];
                    let center = (p + b + c) / 3.;
                    let (d, n) = self.sample(center, None)?;
                    peak = peak.max(d.abs());
                    best += d * d;
                    gradient += d * n / 3.;
                    ring.push((center, (b - p).cross(c - p), b, c));
                }
                if peak < 0.025 {
                    continue;
                }
                let mut next = p;
                let step = (-gradient / (1. + faces.len() as f64 / 9.)).clamp_length_max(0.065);
                'trial: for delta in [step, step * 0.35, (-residual * dir).clamp_length_max(0.065)]
                {
                    if delta.length_squared() < 1e-10 {
                        continue;
                    }
                    let q = p + delta;
                    let d = self.sample(q, None)?.0;
                    let mut val = d * d;
                    if d.abs() > peak || val >= best {
                        continue;
                    }
                    for &(center, old, b, c) in &ring {
                        let new = (b - q).cross(c - q);
                        if new.dot(old) < 0.4 * old.length_squared()
                            || new.length_squared() > 4. * old.length_squared()
                        {
                            continue 'trial;
                        }
                        let e = self.sample(center + delta / 3., None)?.0;
                        val += e * e;
                        if e.abs() > peak || val >= best {
                            continue 'trial;
                        }
                    }
                    best = val;
                    next = q;
                }
                cap.positions[i] = next;
            }
        }
        Ok(())
    }

    fn mesh(&self) -> Result<TriMesh, Failure> {
        let extent = self.radius + self.maximum;
        let cols = ((extent * TAU / PITCH).ceil() as usize).clamp(96, 384);
        let rows = ((extent * FRAC_PI_2 / PITCH).ceil() as usize).clamp(32, 96);
        let rays = (0..cols)
            .map(|i| {
                let t = TAU * i as f64 / cols as f64;
                let dir = self.x * t.cos() + self.y * t.sin();
                self.rim(dir).map(|(o, r)| (dir, o, r))
            })
            .collect::<Result<Vec<_>, _>>()?;
        let mut points = Vec::with_capacity(rows * cols + 1);
        let mut triangles = Vec::with_capacity(cols * (rows * 2 - 1));
        for j in 0..rows {
            let elevation = FRAC_PI_2 * j as f64 / rows as f64;
            let (s, c) = elevation.sin_cos();
            for (i, &(dir, o, r)) in rays.iter().enumerate() {
                points.push(self.root(o, dir * c + self.axis * s, (j == 0).then_some(r))?);
                let a = (j * cols + i) as u32;
                let b = (j * cols + (i + 1) % cols) as u32;
                let w = cols as u32;
                if j + 1 < rows {
                    triangles.push([a, b, a + w]);
                    triangles.push([b, b + w, a + w]);
                } else {
                    triangles.push([a, b, (rows * cols) as u32]);
                }
            }
        }
        points.push(self.root(self.center, self.axis, None)?);
        Ok(TriMesh::new(points, triangles))
    }
}

// The cap must be a single oriented disk that clears the intaglio.
// Use the retained BVH to check even long, unsampled chords.
fn valid_cap(cap: &TriMesh, g: &ShellGuard) -> bool {
    use crate::intersections::{bounds, collision, first_intersection, overlaps};
    if !cap.is_consistently_oriented() || cap.boundary_loops().len() != 1 {
        return false;
    }
    for i in 0..cap.triangle_count() {
        let triangle = cap.triangle(i);
        if cap.triangle_cross(i).length_squared() < 1e-24 || !triangle.iter().all(|p| p.is_finite())
        {
            return false;
        }
        let bbox = bounds(triangle);
        let mut crossed = false;
        g.bvh.visit_aabb(&bbox, |j| {
            let other = g.inner.triangle(j as usize);
            crossed = overlaps(bbox, bounds(other)) && collision(triangle, other);
            crossed
        });
        if crossed {
            return false;
        }
    }
    first_intersection(cap).is_none()
}

fn build(g: &ShellGuard, recovered: bool) -> Result<MinimumShell, Failure> {
    let field = Field::new(g, recovered)?;
    let mut cap = field.mesh()?;
    let raw = cap.clone();
    field.fit_ramp(&mut cap)?;
    if !valid_cap(&cap, g) {
        cap = raw;
        if !valid_cap(&cap, g) {
            return Err(RANGE);
        }
    }
    let normals = cap.vertex_normals();
    let mut count = 0;
    let mut max = 0.0_f64;
    let mut total = 0.;
    let mut check = |p, n: DVec3| -> Result<f64, Failure> {
        if !n.is_finite() || n.length_squared() < 0.5 {
            return Err(RANGE);
        }
        let d = field.sample(p, Some(n))?.0;
        if !d.is_finite() {
            return Err(DISTANCE);
        }
        max = max.max(d.abs());
        total += d * d;
        count += 1;
        Ok(d.abs())
    };
    let mut at_vertex = Vec::with_capacity(cap.vertex_count());
    for (&p, &n) in cap.positions.iter().zip(&normals) {
        at_vertex.push(check(p, n)?);
    }
    let mut errors = Vec::with_capacity(cap.triangle_count());
    for i in 0..cap.triangle_count() {
        let [a, b, c] = cap.triangle(i);
        let center_error = check((a + b + c) / 3., cap.triangle_cross(i).normalize_or_zero())?;
        let error = cap.triangles[i]
            .iter()
            .fold(center_error, |e, &j| e.max(at_vertex[j as usize]));
        errors.push(error as f32);
    }
    let rms = (total / count as f64).sqrt();
    let mut warning = String::new();
    if field.estimated_axis {
        warning.push_str("未记录可靠就位方向，已按分区内壁朝向估算。")
    }
    if max > 0.02 {
        warning.push_str("局部厚度偏差超过 0.02 mm，参考面仅供辅助判断，请复核实际壁厚。")
    }
    Ok(MinimumShell {
        cap,
        inner: g.inner.clone(),
        margin: g.margin.clone(),
        params: g.params,
        max_error: max,
        rms_error: rms,
        errors,
        warning,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{demo_jaw, make_margin_tracer, open_mesh};
    // Sloping wall + flat roof. Pole and rim both have analytic targets.
    fn frustum() -> ShellGuard {
        const N: u32 = 32;
        let ring = |r: f64, z: f64| {
            (0..N).map(move |i| {
                let t = i as f64 * TAU / N as f64;
                DVec3::new(t.cos() * r, t.sin() * r, z)
            })
        };
        let margin: Vec<_> = ring(3., 0.).collect();
        let mut points = margin.clone();
        points.extend(ring(2.2, 3.));
        points.push(3. * DVec3::Z);
        let mut triangles = vec![];
        for a in 0..N {
            let b = (a + 1) % N;
            triangles.extend([[a, a + N, b], [b, a + N, b + N], [a + N, 2 * N, b + N]]);
        }
        let inner = TriMesh::new(points, triangles);
        ShellGuard {
            bvh: crate::api::Bvh::build(&inner),
            inner,
            margin,
            params: BuildParams {
                min_wall: 0.5,
                min_occlusal: 0.65,
                margin_thickness: 0.2,
                thickness_ramp: 1.,
            },
            axis: DVec3::Z,
        }
    }

    #[test]
    fn zones_follow_axis_and_margin_without_a_template() {
        let mut g = frustum();
        let first = build(&g, false).unwrap();
        assert!(
            (first
                .cap
                .positions
                .iter()
                .map(|p| p.z)
                .fold(f64::NEG_INFINITY, f64::max)
                - 3.65)
                .abs()
                < ROOT_EPS
        );
        assert!((first.cap.positions[0].length() - 3.2).abs() < ROOT_EPS);
        g.params.min_occlusal = 0.7;
        let rot = glam::DQuat::from_rotation_x(1.1);
        let t = DVec3::new(3., 11., -5.);
        for p in g.inner.positions.iter_mut().chain(&mut g.margin) {
            *p = t + rot * *p;
        }
        g.axis = rot * g.axis;
        g.bvh = crate::api::Bvh::build(&g.inner);
        let other = build(&g, false).unwrap();
        let h = other
            .cap
            .positions
            .iter()
            .map(|&p| g.axis.dot(p - t))
            .fold(f64::NEG_INFINITY, f64::max);
        assert!((h - 3.7).abs() < ROOT_EPS);
        assert_eq!(other.margin, g.margin);
        assert_eq!(other.inner.positions, g.inner.positions);
        g.margin.clear();
        assert_eq!(build(&g, false).err(), Some(PARTITION));
    }

    #[test]
    fn generated_caps() {
        for (tooth, wall) in [(16, 0.5), (26, 0.5), (46, 0.5), (16, 0.60), (26, 0.60)] {
            let arch = open_mesh(&demo_jaw(tooth, tooth < 30).unwrap(), "ply").unwrap();
            let prep = arch
                .extract_component(if tooth == 26 { 14 } else { 6 })
                .unwrap();
            let mut tracer = make_margin_tracer(&prep).unwrap();
            let sign = if tooth < 30 { -1. } else { 1. };
            let s = prep.extreme_vertex(0., 0., sign);
            let margin = tracer
                .propose_margin(s[0], s[1], s[2], 0., 0., sign)
                .unwrap()
                .native_points()
                .to_vec();
            tracer.set_axis(0., 0., sign).unwrap();
            tracer
                .set_profile(0.02, 0.2, 0.2, 60., -0.04, 0.34)
                .unwrap();
            tracer
                .design_crown(margin, tooth, 0.06, 1., wall, wall, 0.08)
                .unwrap();
            let mut ed = tracer.fitted_editor().unwrap();
            let before = ed.crown_draft().unwrap();
            let model = ed.reference_cap().unwrap();
            assert_eq!(ed.crown_draft().unwrap(), before);
            assert_eq!(model.margin, ed.shell.as_ref().unwrap().margin);
            assert_eq!(ed.outer_offset, model.inner.vertex_count());
            assert_eq!(
                &ed.mesh.positions[..ed.outer_offset],
                &model.inner.positions
            );
            assert_eq!(model.cap.boundary_loops().len(), 1);
            assert_eq!(model.min_wall(), wall);
            assert_eq!(model.min_occlusal(), wall);
            assert_eq!(model.errors.len() * 3, model.indices().len());
            assert_eq!(model.positions().len(), model.normals().len());
            assert_eq!(
                model.errors.iter().copied().fold(0., f32::max),
                model.max_error() as f32
            );
            assert_eq!(model.max_error() > 0.02, !model.warning().is_empty());
            let [x, y, z] =
                (model.margin.iter().sum::<DVec3>() / model.margin.len() as f64).to_array();
            for section in [
                model.slice(x, y, z, 1., 0., 0.),
                model.slice_inner(x, y, z, 1., 0., 0.),
            ] {
                assert!(!section.is_empty());
                assert_eq!(section.len() % 6, 0);
                assert!(
                    section
                        .chunks_exact(3)
                        .all(|p| (p[0] as f64 - x).abs() < 1.0e-5)
                );
            }
            if tooth == 16 && wall == 0.5 {
                let bytes = ed.export_mesh("stl").unwrap();
                let imported =
                    crate::api::make_crown_editor(&open_mesh(&bytes, "stl").unwrap()).unwrap();
                let recovered = imported.reference_cap().unwrap();
                assert!(!recovered.warning().is_empty());
                assert_eq!(recovered.min_wall(), wall);
                let imported_draft = imported.crown_draft().unwrap();
                let reloaded = crate::api::draft::restore_crown_draft(&imported_draft).unwrap();
                assert_eq!(
                    reloaded.minimum_shell().unwrap().positions(),
                    recovered.positions()
                );
                let restored = crate::api::draft::restore_crown_draft(&before).unwrap();
                assert_eq!(
                    restored.minimum_shell().unwrap().positions(),
                    model.positions()
                );
                // Sculpting only the outer surface cannot change the reference.
                ed.mesh.positions[ed.outer_offset].z += 0.01;
                assert_eq!(ed.minimum_shell().unwrap().positions(), model.positions());
                ed.original_ids = false;
                assert_eq!(ed.reference_cap().err(), Some(PARTITION));
                assert_eq!(
                    crate::api::make_crown_editor(&prep)
                        .unwrap()
                        .reference_cap()
                        .err(),
                    Some(PARTITION)
                );
            }
            assert!(model.rms_error() < if wall == 0.5 { 0.01 } else { 0.02 });
        }
    }
}
