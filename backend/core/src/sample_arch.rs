//! Shared synthetic arch layout for the fixture generator and the interactive FDI demo.
use dentcraft_anatomy::{CrownParams, crown};
use dentcraft_case::Fdi;
use dentcraft_design::{ToothParams, prepared_tooth};
use dentcraft_mesh::TriMesh;
use glam::DVec3;
const PROFILE: [(f64, f64); 12] = [
    (-6.5, 0.2),
    (-5.9, 2.9),
    (-4.6, 3.9),
    (-2.5, 4.15),
    (0.0, 4.2),
    (2.5, 4.15),
    (4.6, 3.9),
    (5.9, 2.9),
    (6.5, 0.2),
    (5.6, -2.2),
    (0.0, -3.0),
    (-5.6, -2.2),
];
const STUMP_SCALE: f64 = 0.88;
const MARGIN_Z: f64 = 4.7;
/// 上颌（旋转前）天然牙咬合面顶端统一齐平到的高度：使预备体咬合面（约 8.22）
/// 比天然牙咬合平面低约 2 mm，符合全冠预备的咬合面磨除量。
pub const UPPER_OCCLUSAL_TOP: f64 = 10.15;
const GAP: f64 = 0.25;

// Only the interactive demo uses this asymmetric molar cross-section. Keep
// the original closed topology and the shoulder crease shared by both walls.
fn demo_molar(q: DVec3, code: u8) -> DVec3 {
    let a = q.y.atan2(q.x);
    let side = if matches!(code / 10, 2 | 4) {
        1.0
    } else {
        -1.0
    };
    let t = (q.z - 1.0).clamp(0.0, 1.0);
    let contour = 1.0
        + t * (0.035 - 0.055 * (4.0 * a).cos() + 0.028 * (3.0 * a).sin() - 0.015 * (5.0 * a).cos());
    let upper = code < 30;
    let transverse = if upper { 1.15 } else { 1.04 };
    let skew = if upper { 0.26 } else { 0.12 };
    let wall = ((q.z - 8.0) / 4.0).clamp(0.0, 1.0);
    let shoulder = (0.13 * (2.0 * a).cos() + 0.045 * (3.0 * a).sin()) * t * (1.0 - wall);
    let cap = wall * (0.032 * q.y - 0.022 * side * q.x - 0.03 * q.x * q.y);
    DVec3::new(
        (q.x - side * t * skew * q.y) * contour,
        q.y * contour * (1.0 + t * (transverse - 1.0)),
        q.z + shoulder + cap,
    )
}

pub struct ArchSpec<const N: usize> {
    pub rx: f64,
    pub ry: f64,
    /// 前方在 +Y（+1）还是 −Y（−1）
    pub front: f64,
    /// [(终点角弧度, 7 颗牙 FDI 代码)]；右侧（x<0）终点 205°，左侧（x>0）终点 −25°
    pub sides: [(f64, [u8; N]); 2],
    pub prepared: Option<u8>,
}

fn mid(rx: f64, ry: f64, front: f64, a: f64) -> DVec3 {
    DVec3::new(rx * a.cos(), front * ry * a.sin(), 0.0)
}

fn radial(front: f64, a: f64) -> DVec3 {
    DVec3::new(a.cos(), front * a.sin(), 0.0)
}

struct ArcCurve {
    angles: Vec<f64>,
    lengths: Vec<f64>,
}

impl ArcCurve {
    fn to_end(rx: f64, ry: f64, front: f64, end: f64) -> Self {
        let n = 480;
        let mut angles = Vec::with_capacity(n + 1);
        let mut lengths = Vec::with_capacity(n + 1);
        let mut total = 0.0;
        let mut prev = mid(rx, ry, front, std::f64::consts::FRAC_PI_2);
        for i in 0..=n {
            let a = std::f64::consts::FRAC_PI_2
                + (end - std::f64::consts::FRAC_PI_2) * i as f64 / n as f64;
            let p = mid(rx, ry, front, a);
            if i > 0 {
                total += p.distance(prev);
            }
            angles.push(a);
            lengths.push(total);
            prev = p;
        }
        Self { angles, lengths }
    }

    fn length(&self) -> f64 {
        *self.lengths.last().unwrap_or(&0.0)
    }

    fn angle_at(&self, s: f64) -> f64 {
        let s = s.clamp(0.0, self.length());
        let mut lo = 0;
        let mut hi = self.lengths.len() - 1;
        while hi - lo > 1 {
            let m = (lo + hi) / 2;
            if self.lengths[m] < s {
                lo = m;
            } else {
                hi = m;
            }
        }
        let span = (self.lengths[hi] - self.lengths[lo]).max(1e-12);
        let t = (s - self.lengths[lo]) / span;
        self.angles[lo] + (self.angles[hi] - self.angles[lo]) * t
    }
}

fn signed_volume(mesh: &TriMesh) -> f64 {
    mesh.triangles
        .iter()
        .map(|t| {
            let [a, b, c] = [t[0], t[1], t[2]].map(|v| mesh.positions[v as usize]);
            a.dot(b.cross(c)) / 6.0
        })
        .sum()
}

fn orient_outward(mesh: &mut TriMesh) {
    if signed_volume(mesh) < 0.0 {
        for t in &mut mesh.triangles {
            t.swap(1, 2);
        }
    }
}

fn build_gum<const N: usize>(spec: &ArchSpec<N>) -> TriMesh {
    let start = 208f64.to_radians();
    let end = -28f64.to_radians();
    let stations = 48;
    let m = PROFILE.len();
    let mut positions = Vec::new();
    for k in 0..stations {
        let a = start + (end - start) * k as f64 / (stations - 1) as f64;
        let p = mid(spec.rx, spec.ry, spec.front, a);
        let n = radial(spec.front, a);
        let scale = spec.rx / 25.0;
        for &(u, z) in &PROFILE {
            positions.push(p + n * (u * scale) + DVec3::Z * z);
        }
    }
    let mut triangles = Vec::new();
    for k in 0..stations - 1 {
        for j in 0..m {
            let j2 = (j + 1) % m;
            let a = (k * m + j) as u32;
            let b = (k * m + j2) as u32;
            let c = ((k + 1) * m + j2) as u32;
            let d = ((k + 1) * m + j) as u32;
            triangles.push([a, b, c]);
            triangles.push([a, c, d]);
        }
    }
    for k in [0usize, stations - 1] {
        let mut center = DVec3::ZERO;
        for j in 0..m {
            center += positions[k * m + j];
        }
        center /= m as f64;
        let ci = positions.len() as u32;
        positions.push(center);
        for j in 0..m {
            let j2 = (j + 1) % m;
            let a = (k * m + j) as u32;
            let b = (k * m + j2) as u32;
            triangles.push([ci, a, b]);
        }
    }
    let mut mesh = TriMesh::new(positions, triangles);
    orient_outward(&mut mesh);
    mesh
}

/// 按牙弓弧形排布 7+7 颗牙（+ 可选预备体），返回合并网格（牙冠朝 +Z）。
///
/// `adjust(code, centroid_xy, tip_z)` 返回该牙的 Z 偏移（用于让下颌咬合面逐牙贴合上颌）。
pub fn build_arch<const N: usize>(
    spec: &ArchSpec<N>,
    mut adjust: impl FnMut(u8, DVec3, f64) -> f64,
) -> (TriMesh, Option<TriMesh>) {
    let mut combined = TriMesh::default();
    let mut stump_world: Option<TriMesh> = None;
    let gum = build_gum(spec);
    combined.merge(&gum);
    for (end, codes) in spec.sides {
        let curve = ArcCurve::to_end(spec.rx, spec.ry, spec.front, end);
        let teeth: Vec<(u8, TriMesh, f64)> = codes
            .iter()
            .map(|&code| {
                let t = crown(Fdi::new(code).unwrap(), &CrownParams::default());
                let b = t.mesh.bounds().unwrap();
                (code, t.mesh, b.max.x - b.min.x)
            })
            .collect();
        let need: f64 =
            teeth.iter().map(|(_, _, w)| *w).sum::<f64>() + GAP * (teeth.len() - 1) as f64;
        let layout = ((curve.length() - 1.5) / need).min(1.0);
        let mut cursor = 0.0;
        for (code, mesh, width) in &teeth {
            let w = width * layout;
            let center_s = cursor + w / 2.0;
            cursor += w + GAP;
            let a = curve.angle_at(center_s);
            let p = mid(spec.rx, spec.ry, spec.front, a);
            let y_axis = radial(spec.front, a);
            let z_axis = DVec3::Z;
            // 右手系局部坐标（x = y × z），保证上下颌牙冠三角面缠绕方向一致、法线朝外
            let x_axis = y_axis.cross(z_axis);
            if Some(*code) == spec.prepared {
                let stump = prepared_tooth(&ToothParams::default()).expect("prepared tooth");
                // Keep the simulated preparation inside the selected tooth's footprint.
                let radial_scale = if N == 8 {
                    (w / 11.2).clamp(0.44, STUMP_SCALE)
                } else {
                    STUMP_SCALE
                };
                let z0 = MARGIN_Z - 8.0 * STUMP_SCALE;
                let mut sub = TriMesh::default();
                for q in &stump.mesh.positions {
                    let q = if N == 8 && code % 10 >= 6 {
                        demo_molar(*q, *code)
                    } else {
                        *q
                    };
                    let local = DVec3::new(
                        q.x * radial_scale,
                        q.y * radial_scale,
                        q.z * STUMP_SCALE + z0,
                    );
                    sub.positions.push(
                        DVec3::new(p.x, p.y, 0.0)
                            + x_axis * local.x
                            + y_axis * local.y
                            + z_axis * local.z,
                    );
                }
                sub.triangles = stump.mesh.triangles.clone();
                let b = sub.bounds().unwrap();
                let cen = DVec3::new(
                    (b.min.x + b.max.x) / 2.0,
                    (b.min.y + b.max.y) / 2.0,
                    b.min.z,
                );
                let dz = adjust(*code, cen, b.max.z);
                if dz.abs() > 1e-9 {
                    transform_mesh(&mut sub, |q| q + DVec3::Z * dz);
                }
                stump_world = Some(sub.clone());
                combined.merge(&sub);
                continue;
            }
            // 天然牙保持自然牙冠形态，仅做等比缩放（不压缩 Z 向，避免牙尖变平被误判为预备体）
            let mut sub = TriMesh::default();
            for q in &mesh.positions {
                let local = DVec3::new(q.x * layout, q.y * layout, q.z * layout);
                sub.positions.push(
                    DVec3::new(p.x, p.y, 0.0)
                        + x_axis * local.x
                        + y_axis * local.y
                        + z_axis * local.z,
                );
            }
            sub.triangles = mesh.triangles.clone();
            let b = sub.bounds().unwrap();
            let cen = DVec3::new(
                (b.min.x + b.max.x) / 2.0,
                (b.min.y + b.max.y) / 2.0,
                b.min.z,
            );
            let dz = adjust(*code, cen, b.max.z);
            if dz.abs() > 1e-9 {
                transform_mesh(&mut sub, |q| q + DVec3::Z * dz);
            }
            combined.merge(&sub);
        }
    }
    (combined, stump_world)
}

pub fn transform_mesh(mesh: &mut TriMesh, f: impl Fn(DVec3) -> DVec3) {
    for p in &mut mesh.positions {
        *p = f(*p);
    }
}
