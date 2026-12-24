//! 原生验证：边缘线 → 预备体区域 → 内表面 → 参数化牙冠 → 厚度矫正。
//! 用法：cargo run --release --example probe_design -- <prepared-tooth.stl>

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
    println!(
        "mesh: {} tris, {} verts, bounds {:?}",
        mesh.triangle_count(),
        mesh.vertex_count(),
        mesh.bounds().map(|b| (b.min, b.max))
    );

    let t0 = Instant::now();
    let tracer = MarginTracer::new(std::sync::Arc::new(mesh.clone())).expect("tracer");
    println!("tracer: {:.0} ms", t0.elapsed().as_secs_f64() * 1000.0);

    // 种子点：+Z 方向最外侧顶点
    let axis = DVec3::Z;
    let seed = mesh
        .positions
        .iter()
        .copied()
        .max_by(|a, b| a.dot(axis).partial_cmp(&b.dot(axis)).unwrap())
        .unwrap();
    let t0 = Instant::now();
    let margin = tracer.propose(seed, axis).expect("propose margin");
    println!(
        "margin: {} pts, len {:.2} mm, {:.0} ms",
        margin.points.len(),
        margin
            .points
            .iter()
            .zip(margin.points.iter().cycle().skip(1))
            .take(margin.points.len())
            .map(|(a, b)| a.distance(*b))
            .sum::<f64>(),
        t0.elapsed().as_secs_f64() * 1000.0
    );

    // region 种子：从边缘线中心沿轴向下射线首击
    let bvh = Bvh::build(&mesh);
    let centroid = margin.points.iter().copied().sum::<DVec3>() / margin.points.len() as f64;
    let region_seed = bvh
        .raycast(&mesh, centroid + axis * 50.0, -axis)
        .expect("raycast region seed")
        .point;
    println!("region seed: {:?}", region_seed);
    let region = tracer.region(&margin, region_seed);
    println!("region: {} triangles", region.len());

    for step in [0.05_f64, 0.025] {
        let params = InnerSurfaceParams {
            cement_gap: 0.05,
            margin_seal_width: 0.8,
            grid_step: step,
            ..InnerSurfaceParams::default()
        };
        let t0 = Instant::now();
        let inner = match inner_surface(&mesh, &region, &margin.points, axis, &params) {
            Ok(i) => i,
            Err(e) => {
                println!("grid_step {step}: inner_surface FAILED: {e}");
                continue;
            }
        };
        println!(
            "grid_step {step}: inner {} tris, {} verts, boundary {}, {:.0} ms",
            inner.mesh.triangle_count(),
            inner.mesh.vertex_count(),
            inner.boundary.len(),
            t0.elapsed().as_secs_f64() * 1000.0
        );

        let fdi = Fdi::new(46).unwrap();
        let shape = ShapeParams::default();
        let template = crown(fdi, &shape);
        println!(
            "  template: {} tris, cervical {}",
            template.mesh.triangle_count(),
            template.cervical.len()
        );
        let placement = auto_placement(
            &inner,
            &template.mesh,
            &template.cervical,
            inner.axis,
            None,
        );
        println!(
            "  placement origin {:?} occlusal {:?} mesial {:?} scale {:?}",
            placement.origin, placement.occlusal, placement.mesial, placement.scale
        );
        let crown_params = CrownParams::new(1.0, 0.6);
        let t0 = Instant::now();
        match build_crown(
            &inner,
            &template.mesh,
            &template.cervical,
            placement,
            &crown_params,
        ) {
            Ok(built) => {
                let b = built.mesh.bounds().unwrap();
                println!(
                    "  crown OK: {} tris, {} verts, min_thickness {:.3} mm, thickened_area {:.1}, max_thickening {:.3}, closed={}, {:.0} ms",
                    built.mesh.triangle_count(),
                    built.mesh.vertex_count(),
                    built.report.min_thickness,
                    built.report.thickened_area,
                    built.report.max_thickening,
                    built.mesh.is_closed(),
                    t0.elapsed().as_secs_f64() * 1000.0
                );
                println!(
                    "  crown bounds min {:?} max {:?}",
                    b.min, b.max
                );
            }
            Err(e) => println!("  crown FAILED: {e}"),
        }
    }
}
