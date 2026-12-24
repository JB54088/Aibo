//! 生成 PLY / OBJ 与独立牙冠测试模型（任务 8：多格式导入 + 牙冠模型直接编辑）。
//!
//! 用法：cargo run --release --example gen_formats -- <fixtures 目录>
//!
//! 产出（全部来自真实解析 / 算法，不是手写假数据）：
//! * prepared-tooth.ply / prepared-tooth.obj：单颗预备体（由 prepared-tooth.stl 转换；
//!   PLY 为二进制、OBJ 为文本）；
//! * prepared-arch.ply / prepared-arch.obj：模拟上颌全牙列（15 个壳体，由 prepared-arch.stl 转换）；
//! * crown-16.stl / crown-16.ply / crown-16.obj：用 DentCraft 真实算法为 16 号牙生成的
//!   完整水密牙冠（边缘线 → 内表面 → 解剖模板 → 自动就位 → build_crown），
//!   作为"导入牙冠模型并直接调整"的测试对象。

use std::sync::Arc;
use std::time::Instant;

use dentcraft_anatomy::{CrownParams as ShapeParams, crown};
use dentcraft_case::Fdi;
use dentcraft_design::{
    CrownParams, InnerSurfaceParams, MarginTracer, auto_placement, build_crown, inner_surface,
};
use dentcraft_io::{read_stl, write_obj, write_ply_binary, write_stl_binary};
use dentcraft_mesh::{Bvh, TriMesh};
use glam::DVec3;

fn write_all(dir: &str, stem: &str, mesh: &TriMesh) {
    let stl = write_stl_binary(mesh);
    let ply = write_ply_binary(mesh);
    let obj = write_obj(mesh).into_bytes();
    std::fs::write(format!("{dir}/{stem}.stl"), &stl).expect("write stl");
    std::fs::write(format!("{dir}/{stem}.ply"), &ply).expect("write ply");
    std::fs::write(format!("{dir}/{stem}.obj"), &obj).expect("write obj");
    println!(
        "{stem}: {} tris, {} verts | stl {} B, ply {} B, obj {} B",
        mesh.triangle_count(),
        mesh.vertex_count(),
        stl.len(),
        ply.len(),
        obj.len()
    );
}

/// 用真实算法为单颗预备体生成完整牙冠（返回 build_crown 输出的水密网格）。
fn design_crown_for(mesh: &TriMesh, tooth: u8) -> TriMesh {
    let axis = DVec3::Z;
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
    let template = crown(fdi, &ShapeParams::default());
    let placement = auto_placement(&inner, &template.mesh, &template.cervical, inner.axis, None);
    let built = build_crown(
        &inner,
        &template.mesh,
        &template.cervical,
        placement,
        &CrownParams::new(1.0, 0.6),
    )
    .expect("build crown");
    println!(
        "crown-{tooth}: inner {} tris, crown {} tris, closed={}, min_thickness={:.3} mm",
        inner.mesh.triangle_count(),
        built.mesh.triangle_count(),
        built.mesh.is_closed(),
        built.report.min_thickness
    );
    built.mesh
}

mod common;

fn main() {
    let dir = std::env::args()
        .nth(1)
        .unwrap_or_else(|| common::FIXTURES.to_string());

    let t0 = Instant::now();
    let tooth_bytes = std::fs::read(format!("{dir}/prepared-tooth.stl")).expect("read prepared-tooth.stl");
    let tooth = read_stl(&tooth_bytes).expect("parse prepared-tooth.stl");
    // 单颗预备体只需要 PLY / OBJ 两种格式（STL 已存在）
    let ply = write_ply_binary(&tooth);
    let obj = write_obj(&tooth).into_bytes();
    std::fs::write(format!("{dir}/prepared-tooth.ply"), &ply).expect("write ply");
    std::fs::write(format!("{dir}/prepared-tooth.obj"), &obj).expect("write obj");
    println!(
        "prepared-tooth: {} tris, {} verts | ply {} B, obj {} B",
        tooth.triangle_count(),
        tooth.vertex_count(),
        ply.len(),
        obj.len()
    );

    let arch_bytes =
        std::fs::read(format!("{dir}/prepared-arch.stl")).expect("read prepared-arch.stl");
    let arch = read_stl(&arch_bytes).expect("parse prepared-arch.stl");
    let arch_ply = write_ply_binary(&arch);
    let arch_obj = write_obj(&arch).into_bytes();
    std::fs::write(format!("{dir}/prepared-arch.ply"), &arch_ply).expect("write arch ply");
    std::fs::write(format!("{dir}/prepared-arch.obj"), &arch_obj).expect("write arch obj");
    println!(
        "prepared-arch: {} tris, {} verts | ply {} B, obj {} B",
        arch.triangle_count(),
        arch.vertex_count(),
        arch_ply.len(),
        arch_obj.len()
    );

    let crown_mesh = design_crown_for(&tooth, 16);
    write_all(&dir, "crown-16", &crown_mesh);
    println!("done in {:.1} s", t0.elapsed().as_secs_f64());
}
