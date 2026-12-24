//! 原生探测：不同 FDI 牙位 + 形态参数能否在同一个预备体上成功装配。
//! 用法：cargo run --release --example probe_teeth -- <prepared-tooth.stl>

use std::sync::Arc;
use std::time::Instant;

use dentcraft_anatomy::{CrownParams as ShapeParams, crown};
use dentcraft_case::Fdi;
use dentcraft_design::{
    CrownParams, InnerSurfaceParams, MarginTracer, auto_placement, build_crown, inner_surface,
};
use dentcraft_io::read_stl;
use dentcraft_mesh::{Bvh, TriMesh};
use glam::DVec3;

mod common;

fn main() {
    let path = std::env::args()
        .nth(1)
        .unwrap_or_else(|| format!("{}/prepared-tooth.stl", common::FIXTURES));
    let bytes = std::fs::read(&path).expect("read stl");
    let mesh: TriMesh = read_stl(&bytes).expect("parse stl");
    let shared = Arc::new(mesh.clone());
    let tracer = MarginTracer::new(shared.clone()).expect("tracer");
    let axis = DVec3::Z;
    let seed = mesh
        .positions
        .iter()
        .copied()
        .max_by(|a, b| a.dot(axis).partial_cmp(&b.dot(axis)).unwrap())
        .unwrap();
    let margin = tracer.propose(seed, axis).expect("propose margin");
    let bvh = Bvh::build(&mesh);
    let centroid = margin.points.iter().copied().sum::<DVec3>() / margin.points.len() as f64;
    let region_seed = bvh
        .raycast(&mesh, centroid + axis * 50.0, -axis)
        .expect("region seed")
        .point;
    let region = tracer.region(&margin, region_seed);
    let params = InnerSurfaceParams {
        cement_gap: 0.05,
        margin_seal_width: 0.8,
        grid_step: 0.08,
        ..InnerSurfaceParams::default()
    };
    let t0 = Instant::now();
    let inner = inner_surface(&mesh, &region, &margin.points, axis, &params).expect("inner");
    println!("inner built in {:.0} ms", t0.elapsed().as_secs_f64() * 1000.0);
    let inner_axis = inner.axis;
    println!("inner axis = {:?}", inner_axis);

    let build = CrownParams::new(1.0, 0.6);
    println!("\n== 各牙位默认形态装配测试 ==");
    for code in [
        11u8, 12, 13, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 27, 28, 31, 32, 33, 34, 35, 36, 37,
        38, 41, 42, 43, 44, 45, 46, 47, 48,
    ] {
        let fdi = match Fdi::new(code) {
            Ok(f) => f,
            Err(e) => {
                println!("{code}: invalid fdi {e}");
                continue;
            }
        };
        let template = crown(fdi, &ShapeParams::default());
        let t0 = Instant::now();
        let placement =
            auto_placement(&inner, &template.mesh, &template.cervical, inner_axis, None);
        let res = build_crown(&inner, &template.mesh, &template.cervical, placement, &build);
        match res {
            Ok(b) => {
                let bounds = b.mesh.bounds().unwrap();
                println!(
                    "OK  {code}: tris {:>6}, min_t {:.3}, closed {}, scale ({:.2},{:.2},{:.2}), size ({:.1},{:.1},{:.1}) mm, {:.0} ms",
                    b.mesh.triangle_count(),
                    b.report.min_thickness,
                    b.mesh.is_closed(),
                    placement.scale.x,
                    placement.scale.y,
                    placement.scale.z,
                    bounds.max.x - bounds.min.x,
                    bounds.max.y - bounds.min.y,
                    bounds.max.z - bounds.min.z,
                    t0.elapsed().as_secs_f64() * 1000.0
                );
            }
            Err(e) => println!("ERR {code}: {e}"),
        }
    }

    println!("\n== 形态参数测试（以 46 为例）==");
    let fdi = Fdi::new(46).unwrap();
    for (name, p) in [
        ("default", ShapeParams::default()),
        (
            "mesiodistal 1.1",
            ShapeParams { mesiodistal: 1.1, ..Default::default() },
        ),
        (
            "buccolingual 1.1",
            ShapeParams { buccolingual: 1.1, ..Default::default() },
        ),
        (
            "height 1.1",
            ShapeParams { height: 1.1, ..Default::default() },
        ),
        (
            "wear 0.4",
            ShapeParams { wear: 0.4, ..Default::default() },
        ),
        (
            "cusp_height 1.2",
            ShapeParams { cusp_height: 1.2, ..Default::default() },
        ),
    ] {
        let template = crown(fdi, &p);
        let placement =
            auto_placement(&inner, &template.mesh, &template.cervical, inner_axis, None);
        let res = build_crown(&inner, &template.mesh, &template.cervical, placement, &build);
        match res {
            Ok(b) => {
                let bounds = b.mesh.bounds().unwrap();
                println!(
                    "OK  {name}: tris {}, min_t {:.3}, scale ({:.2},{:.2},{:.2}), size ({:.1},{:.1},{:.1})",
                    b.mesh.triangle_count(),
                    b.report.min_thickness,
                    placement.scale.x,
                    placement.scale.y,
                    placement.scale.z,
                    bounds.max.x - bounds.min.x,
                    bounds.max.y - bounds.min.y,
                    bounds.max.z - bounds.min.z
                );
            }
            Err(e) => println!("ERR {name}: {e}"),
        }
    }
}
