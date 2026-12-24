//! 生成模拟上颌全牙列扫描 STL（开发 / 演示测试数据）。
//!
//! 内容：上颌 14 颗解剖牙冠（DentCraft anatomy 模板 17–11 / 21–27，按牙弓弧长排布，
//! 带牙龈牙弓底座）+ 16 号牙为预备体（DentCraft synthetic `prepared_tooth`）。
//! 每颗牙、牙龈、预备体都是独立壳体（连通分片），等价于"分牙后的全牙列模型"，
//! 前端可在模型上点选目标牙，只对该牙识别边缘线并生成牙冠。
//!
//! 用法：cargo run --release --example gen_arch_scan -- <输出.stl> [meta.json]

use dentcraft_anatomy::{CrownParams, crown};
use dentcraft_case::Fdi;
use dentcraft_design::{ToothParams, prepared_tooth};
use dentcraft_io::write_stl_binary;
use dentcraft_mesh::TriMesh;
use glam::DVec3;

/// 牙弓椭圆（毫米）。
const RX: f64 = 25.0;
const RY: f64 = 28.0;
/// 牙龈牙弓横截面（径向 u, 高度 z）：闭合轮廓。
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
/// 天然牙颈部（牙冠模板 z=0 平面）高度：埋入牙龈约 0.8 mm。
const CERVICAL_Z: f64 = 3.4;
/// 预备体（16 号牙）：统一缩放、边缘线高度。
const STUMP_SCALE: f64 = 0.88;
const MARGIN_Z: f64 = 4.7;
const PREPARED_TOOTH: u8 = 16;
/// 天然牙牙冠纵向放大系数（补偿模拟牙弓中较矮的牙冠，使咬合面与修复牙冠协调）。
const NATURAL_Z_STRETCH: f64 = 1.1;

fn midline(a: f64) -> DVec3 {
    DVec3::new(RX * a.cos(), RY * a.sin(), 0.0)
}

fn radial(a: f64) -> DVec3 {
    DVec3::new(a.cos(), a.sin(), 0.0)
}

/// 从牙弓正中（a = 90°）到给定端角的弧长参数化。
struct ArcCurve {
    angles: Vec<f64>,
    lengths: Vec<f64>,
}

impl ArcCurve {
    fn to_end(end: f64) -> Self {
        let n = 480;
        let mut angles = Vec::with_capacity(n + 1);
        let mut lengths = Vec::with_capacity(n + 1);
        let mut total = 0.0;
        let mut prev = midline(std::f64::consts::FRAC_PI_2);
        for i in 0..=n {
            let a = std::f64::consts::FRAC_PI_2
                + (end - std::f64::consts::FRAC_PI_2) * i as f64 / n as f64;
            let p = midline(a);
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
            let mid = (lo + hi) / 2;
            if self.lengths[mid] < s {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let span = (self.lengths[hi] - self.lengths[lo]).max(1e-12);
        let t = (s - self.lengths[lo]) / span;
        self.angles[lo] + (self.angles[hi] - self.angles[lo]) * t
    }
}

/// 牙龈牙弓底座：沿牙弓椭圆扫掠闭合横截面，两端用扇形封口。
fn build_gum() -> TriMesh {
    let start = -25f64.to_radians();
    let end = 205f64.to_radians();
    let stations = 48;
    let m = PROFILE.len();
    let mut positions = Vec::new();
    for k in 0..stations {
        let a = start + (end - start) * k as f64 / (stations - 1) as f64;
        let p = midline(a);
        let n = radial(a);
        for &(u, z) in &PROFILE {
            positions.push(p + n * u + DVec3::Z * z);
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
    // 两端封口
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
    // 用有符号体积判定朝向，必要时整体翻转，保证法线朝外。
    orient_outward(&mut mesh);
    mesh
}

/// 有符号体积（闭合网格），用于判定三角面朝向。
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

fn main() {
    let out = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "prepared-arch.stl".to_string());
    let meta_out = std::env::args().nth(2);

    let mut combined = TriMesh::default();
    let gum = build_gum();
    println!(
        "gum: {} tris, {} verts",
        gum.triangle_count(),
        gum.vertex_count()
    );
    combined.merge(&gum);

    // 牙弓两侧（+1：患者右侧 1x 象限，a 从 90° 增大；-1：患者左侧 2x 象限，a 从 90° 减小）
    let sides: [(f64, f64, [u8; 7]); 2] = [
        (
            205f64.to_radians(),
            1.0,
            [11, 12, 13, 14, 15, 16, 17],
        ),
        (
            -25f64.to_radians(),
            -1.0,
            [21, 22, 23, 24, 25, 26, 27],
        ),
    ];
    let gap = 0.25;
    let mut meta_stump: Option<(DVec3, f64)> = None;
    // 17 号天然牙牙冠咬合面最高点（世界坐标），供前端在多壳体模型上点选单颗牙冠编辑
    let mut meta_crown17: Option<DVec3> = None;

    for (end, _sign, codes) in sides {
        let curve = ArcCurve::to_end(end);
        // 取得每颗牙的天然牙冠宽度（近远中径）与长度
        let teeth: Vec<(u8, TriMesh, f64, f64)> = codes
            .iter()
            .map(|&code| {
                let t = crown(Fdi::new(code).unwrap(), &CrownParams::default());
                let b = t.mesh.bounds().unwrap();
                (code, t.mesh, b.max.x - b.min.x, b.max.z)
            })
            .collect();
        let need: f64 =
            teeth.iter().map(|(_, _, w, _)| *w).sum::<f64>() + gap * (teeth.len() - 1) as f64;
        let layout = ((curve.length() - 1.5) / need).min(1.0);
        println!(
            "side end {:.0}°: arc {:.2} mm, teeth need {:.2} mm, layout scale {:.3}",
            end.to_degrees(),
            curve.length(),
            need,
            layout
        );

        let mut cursor = 0.0;
        for (code, mesh, width, _height) in &teeth {
            let w = width * layout;
            let center_s = cursor + w / 2.0;
            cursor += w + gap;
            let a = curve.angle_at(center_s);
            let p = midline(a);
            let y_axis = radial(a);
            let z_axis = DVec3::Z;
            let x_axis = y_axis.cross(z_axis);

            if *code == PREPARED_TOOTH {
                let stump = prepared_tooth(&ToothParams::default()).expect("prepared tooth");
                let z0 = MARGIN_Z - 8.0 * STUMP_SCALE;
                let mut sub = TriMesh::default();
                for q in &stump.mesh.positions {
                    let local = DVec3::new(
                        q.x * STUMP_SCALE,
                        q.y * STUMP_SCALE,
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
                combined.merge(&sub);
                // 预备体顶面中心（世界坐标），供前端自动化点击拾取用
                let top = DVec3::new(p.x, p.y, MARGIN_Z + 4.0 * STUMP_SCALE);
                meta_stump = Some((top, a.to_degrees()));
                println!(
                    "prepared {code}: station ({:.2}, {:.2}, a={:.1}°), stump {} tris, top z={:.2}",
                    p.x,
                    p.y,
                    a.to_degrees(),
                    sub.triangle_count(),
                    top.z
                );
                continue;
            }

            let mut sub = TriMesh::default();
            for q in &mesh.positions {
                let local = DVec3::new(
                    q.x * layout,
                    q.y * layout,
                    q.z * layout * NATURAL_Z_STRETCH + CERVICAL_Z,
                );
                sub.positions.push(
                    DVec3::new(p.x, p.y, 0.0)
                        + x_axis * local.x
                        + y_axis * local.y
                        + z_axis * local.z,
                );
            }
            sub.triangles = mesh.triangles.clone();
            if *code == 17 {
                if let Some(top) = sub
                    .positions
                    .iter()
                    .copied()
                    .filter(|p| p.is_finite())
                    .max_by(|a, b| a.z.partial_cmp(&b.z).unwrap_or(std::cmp::Ordering::Equal))
                {
                    meta_crown17 = Some(top);
                }
            }
            combined.merge(&sub);
        }
    }

    let bounds = combined.bounds().unwrap();
    println!(
        "combined: {} tris, {} verts, bounds min {:?} max {:?}",
        combined.triangle_count(),
        combined.vertex_count(),
        bounds.min,
        bounds.max
    );
    let bytes = write_stl_binary(&combined);
    std::fs::write(&out, &bytes).expect("write stl");
    println!("wrote {out} ({} bytes)", bytes.len());

    if let (Some(meta_path), Some((top, angle))) = (meta_out, meta_stump) {
        let crown17 = match meta_crown17 {
            Some(p) => format!(
                ",\n  \"crown17Point\": [{:.4}, {:.4}, {:.4}]",
                p.x, p.y, p.z
            ),
            None => String::new(),
        };
        let json = format!(
            "{{\n  \"tooth\": {PREPARED_TOOTH},\n  \"pickPoint\": [{:.4}, {:.4}, {:.4}],\n  \"stationAngleDeg\": {:.2},\n  \"marginZ\": {:.3}{crown17}\n}}\n",
            top.x, top.y, top.z, angle, MARGIN_Z
        );
        std::fs::write(&meta_path, json).expect("write meta");
        println!("wrote {meta_path}");
    }
}
