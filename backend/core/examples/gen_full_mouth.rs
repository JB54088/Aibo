//! 生成模拟"同一名患者口腔"的上下颌两层扫描（多文件叠加 + FDI 自动划分测试数据）。
//!
//! 产出：
//! * `mouth-upper.ply / .stl`：上颌 14 颗牙（17–11 / 21–27，其中 16 号为预备体）+ 牙龈牙弓，
//!   牙冠朝下（−Z），处于咬合参考坐标系；
//! * `mouth-lower.ply / .stl`：下颌 14 颗牙（47–41 / 31–37）+ 牙龈牙弓，牙冠朝上（+Z），
//!   与上颌咬合面间隙约 0.15 mm；
//! * `mouth-meta.json`：分层信息与预期牙位数。
//!
//! 用法：cargo run --release --example gen_full_mouth -- <输出目录>

use dentcraft_anatomy::{CrownParams, crown};
use dentcraft_case::Fdi;
use dentcraft_design::{
    CrownParams as BuildCrownParams, InnerSurfaceParams, MarginTracer, auto_placement, build_crown,
    inner_surface,
};
use dentcraft_io::{write_ply_binary, write_stl_binary};
use dentcraft_mesh::{Bvh, TriMesh};
use glam::DVec3;
use std::sync::Arc;

#[path = "../src/api/sample_arch.rs"]
mod sample_arch;
use sample_arch::*;

/// 用真实算法为预备体生成牙冠（返回牙冠网格），用于参考坐标系里放置对颌牙。
fn design_crown_for(mesh: &TriMesh, tooth: u8, axis: DVec3) -> TriMesh {
    let axis = axis.normalize();
    let seed = mesh
        .positions
        .iter()
        .copied()
        .max_by(|a, b| a.dot(axis).partial_cmp(&b.dot(axis)).unwrap())
        .expect("seed");
    let tracer = MarginTracer::new(Arc::new(mesh.clone())).expect("tracer");
    let margin = tracer.propose(seed, axis).expect("propose margin");
    let bvh = Bvh::build(mesh);
    let centroid = margin.points.iter().copied().sum::<DVec3>() / margin.points.len() as f64;
    let region_seed = bvh
        .raycast(mesh, centroid + axis * 50.0, -axis)
        .expect("region seed")
        .point;
    let region = tracer.region(&margin, region_seed);
    let inner = inner_surface(
        mesh,
        &region,
        &margin.points,
        axis,
        &InnerSurfaceParams {
            cement_gap: 0.05,
            margin_seal_width: 0.8,
            grid_step: 0.08,
            ..InnerSurfaceParams::default()
        },
    )
    .expect("inner surface");
    let fdi = Fdi::new(tooth).expect("fdi");
    let template = crown(fdi, &CrownParams::default());
    let placement = auto_placement(&inner, &template.mesh, &template.cervical, inner.axis, None);
    let built = build_crown(
        &inner,
        &template.mesh,
        &template.cervical,
        placement,
        &BuildCrownParams::new(1.0, 0.6),
    )
    .expect("build crown");
    built.mesh
}

fn z_range(mesh: &TriMesh) -> (f64, f64) {
    let b = mesh.bounds().unwrap();
    (b.min.z, b.max.z)
}

mod common;

fn main() {
    let dir = std::env::args()
        .nth(1)
        .unwrap_or_else(|| common::FIXTURES.to_string());

    // 上颌：先按 +Z 牙冠方向生成（记录每颗牙的中心与咬合面高度），
    // 再绕 X 轴旋转 180°（牙冠朝下、前方 −Y）并整体平移到参考坐标系。
    let upper_spec = ArchSpec {
        rx: 25.0,
        ry: 28.0,
        front: 1.0,
        sides: [
            (205f64.to_radians(), [11, 12, 13, 14, 15, 16, 17]),
            (-25f64.to_radians(), [21, 22, 23, 24, 25, 26, 27]),
        ],
        prepared: Some(16),
    };
    let (mut upper, stump_before) = build_arch(&upper_spec, |code, _cen, tip| {
        if code == 16 {
            0.0
        } else {
            UPPER_OCCLUSAL_TOP - tip
        }
    });
    let mut stump = stump_before.expect("stump 16");
    transform_mesh(&mut upper, |p| DVec3::new(p.x, -p.y, -p.z));
    transform_mesh(&mut stump, |p| DVec3::new(p.x, -p.y, -p.z));
    let (u_min, _u_max) = z_range(&upper);
    const OCCLUSAL_Z: f64 = 20.0;
    let upper_shift = OCCLUSAL_Z - u_min;
    transform_mesh(&mut upper, |p| p + DVec3::Z * upper_shift);
    transform_mesh(&mut stump, |p| p + DVec3::Z * upper_shift);
    let (u_min, u_max) = z_range(&upper);

    // 用真实算法为上颌 16 号预备体生成牙冠（牙冠朝 -Z），其最低点作为对颌 46 的咬合参考
    let crown16 = design_crown_for(&stump, 16, DVec3::new(0.0, 0.0, -1.0));
    let crown16_min_z = crown16.bounds().unwrap().min.z;
    println!(
        "crown16 (reference): {} tris, z [{:.3}, {:.3}], stump table z {:.3}",
        crown16.triangle_count(),
        crown16_min_z,
        crown16.bounds().unwrap().max.z,
        stump.bounds().unwrap().min.z
    );
    // 旋转 + 平移后的上颌每颗牙：天然牙咬合面已统一齐平到 20.0 mm，预备体咬合面约 21.93 mm

    // 下颌：牙冠朝上（+Z），前方 −Y；每颗下颌牙按最近的上颌同名牙把咬合面放到其下方 0.15 mm。
    let lower_spec = ArchSpec {
        rx: 24.0,
        ry: 27.0,
        front: -1.0,
        sides: [
            (205f64.to_radians(), [41, 42, 43, 44, 45, 46, 47]),
            (-25f64.to_radians(), [31, 32, 33, 34, 35, 36, 37]),
        ],
        prepared: None,
    };
    // 下颌牙列：36 / 46 的咬合面贴合上颌 16 参考牙冠（间隙 0.25 mm），其余牙最高点在 19.85 mm
    let target46 = crown16_min_z - 0.25;
    let (mut lower, _) = build_arch(&lower_spec, |code, _cen, tip| {
        if code == 46 {
            target46 - tip
        } else {
            19.85 - tip
        }
    });
    lower.merge(&TriMesh::default());
    transform_mesh(&mut lower, |p| p);
    let (l_min, l_max) = z_range(&lower);

    for (stem, mesh) in [("mouth-upper", &upper), ("mouth-lower", &lower)] {
        std::fs::write(format!("{dir}/{stem}.ply"), write_ply_binary(mesh)).expect("write ply");
        std::fs::write(format!("{dir}/{stem}.stl"), write_stl_binary(mesh)).expect("write stl");
        println!(
            "{stem}: {} tris, {} verts, z [{:.2}, {:.2}]",
            mesh.triangle_count(),
            mesh.vertex_count(),
            mesh.bounds().unwrap().min.z,
            mesh.bounds().unwrap().max.z
        );
    }
    let mut merged = upper.clone();
    merged.merge(&lower);
    let meta = format!(
        "{{\"upper\": {{\"teeth\": 14, \"prepared\": 16, \"triangles\": {}, \"zMin\": {:.3}, \"zMax\": {:.3}}},\n  \"lower\": {{\"teeth\": 14, \"triangles\": {}, \"zMin\": {:.3}, \"zMax\": {:.3}}},\n  \"occlusalGapMm\": 0.15,\n  \"crown16OcclusalRefZ\": {:.3},\n  \"expectedTeeth\": 28,\n  \"mergedTriangles\": {}\n}}\n",
        upper.triangle_count(),
        u_min,
        u_max,
        lower.triangle_count(),
        l_min,
        l_max,
        crown16_min_z,
        merged.triangle_count()
    );
    std::fs::write(format!("{dir}/mouth-meta.json"), meta).expect("write meta");
    println!(
        "upper z [{u_min:.2}, {u_max:.2}], lower z [{l_min:.2}, {l_max:.2}], merged tris {}",
        merged.triangle_count()
    );
}
