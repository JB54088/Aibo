//! 原生实验：牙冠自动就位后，对 CrownPlacement 施加平移/旋转/缩放，
//! 重新调用 build_crown，观察哪些变换能通过算法认证以及耗时分布。
//!
//! 用法：cargo run --release --example probe_transform -- <prepared-tooth.stl>

use std::f64::consts::PI;
use std::time::Instant;

use dentcraft_anatomy::{CrownParams as ShapeParams, crown};
use dentcraft_case::Fdi;
use dentcraft_design::{
    CrownParams, CrownPlacement, InnerSurfaceParams, MarginTracer, auto_placement, build_crown,
    inner_surface,
};
use dentcraft_io::read_stl;
use dentcraft_mesh::{Bvh, TriMesh};
use glam::{DQuat, DVec3};

fn bounds(mesh: &TriMesh) -> (DVec3, DVec3) {
    let b = mesh.bounds().unwrap();
    (b.min, b.max)
}

mod common;

fn main() {
    let path = std::env::args()
        .nth(1)
        .unwrap_or_else(|| format!("{}/prepared-tooth.stl", common::FIXTURES));
    let bytes = std::fs::read(&path).expect("read stl");
    let mesh: TriMesh = read_stl(&bytes).expect("parse stl");
    let arc = std::sync::Arc::new(mesh.clone());
    let t = Instant::now();
    let tracer = MarginTracer::new(arc).expect("tracer");
    let axis = DVec3::Z;
    let seed = mesh
        .positions
        .iter()
        .copied()
        .max_by(|a, b| a.dot(axis).partial_cmp(&b.dot(axis)).unwrap())
        .unwrap();
    let margin = tracer.propose(seed, axis).expect("propose");
    println!("propose: {:.0} ms", t.elapsed().as_secs_f64() * 1000.0);
    let bvh = Bvh::build(&mesh);
    let centroid = margin.points.iter().copied().sum::<DVec3>() / margin.points.len() as f64;
    let region_seed = bvh
        .raycast(&mesh, centroid + axis * 50.0, -axis)
        .expect("region seed")
        .point;
    let region = tracer.region(&margin, region_seed);
    let t = Instant::now();
    let inner = inner_surface(
        &mesh,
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
    .expect("inner");
    println!("inner_surface: {:.0} ms", t.elapsed().as_secs_f64() * 1000.0);
    let template = crown(Fdi::new(46).unwrap(), &ShapeParams::default());
    let base = auto_placement(&inner, &template.mesh, &template.cervical, inner.axis, None);
    println!(
        "base placement: origin={:?} scale={:?} occlusal={:?}",
        base.origin, base.scale, base.occlusal
    );
    let t = Instant::now();
    let crown0 = build_crown(
        &inner,
        &template.mesh,
        &template.cervical,
        base,
        &CrownParams::new(1.0, 0.6),
    )
    .expect("base build");
    let (min, max) = bounds(&crown0.mesh);
    println!(
        "base build_crown: {:.0} ms, tris={}, min_thickness={:.3}, closed={}, bounds z={:.3}..{:.3}, x={:.3}..{:.3}, y={:.3}..{:.3}",
        t.elapsed().as_secs_f64() * 1000.0,
        crown0.mesh.triangle_count(),
        crown0.report.min_thickness,
        crown0.mesh.is_closed(),
        min.z,
        max.z,
        min.x,
        max.x,
        min.y,
        max.y
    );

    println!("\n== transforms ==");
    let cases: Vec<(&str, DVec3, DQuat, f64)> = vec![
        ("identity", DVec3::ZERO, DQuat::IDENTITY, 1.0),
        ("translate +z 0.2", DVec3::new(0.0, 0.0, 0.2), DQuat::IDENTITY, 1.0),
        ("translate +z 0.5", DVec3::new(0.0, 0.0, 0.5), DQuat::IDENTITY, 1.0),
        ("translate +z 1.0", DVec3::new(0.0, 0.0, 1.0), DQuat::IDENTITY, 1.0),
        ("translate -z 0.2", DVec3::new(0.0, 0.0, -0.2), DQuat::IDENTITY, 1.0),
        ("translate +x 0.2", DVec3::new(0.2, 0.0, 0.0), DQuat::IDENTITY, 1.0),
        ("translate +x 0.5", DVec3::new(0.5, 0.0, 0.0), DQuat::IDENTITY, 1.0),
        ("translate +y 0.2", DVec3::new(0.0, 0.2, 0.0), DQuat::IDENTITY, 1.0),
        ("translate +y 0.5", DVec3::new(0.0, 0.5, 0.0), DQuat::IDENTITY, 1.0),
        ("translate (+0.3,+0.3,+0.3)", DVec3::new(0.3, 0.3, 0.3), DQuat::IDENTITY, 1.0),
        ("rotate z 5deg", DVec3::ZERO, DQuat::from_axis_angle(DVec3::Z, 5.0_f64.to_radians()), 1.0),
        ("rotate z 10deg", DVec3::ZERO, DQuat::from_axis_angle(DVec3::Z, 10.0_f64.to_radians()), 1.0),
        ("rotate z 20deg", DVec3::ZERO, DQuat::from_axis_angle(DVec3::Z, 20.0_f64.to_radians()), 1.0),
        ("rotate z 45deg", DVec3::ZERO, DQuat::from_axis_angle(DVec3::Z, 45.0_f64.to_radians()), 1.0),
        ("rotate x 5deg", DVec3::ZERO, DQuat::from_axis_angle(DVec3::X, 5.0_f64.to_radians()), 1.0),
        ("rotate x 10deg", DVec3::ZERO, DQuat::from_axis_angle(DVec3::X, 10.0_f64.to_radians()), 1.0),
        ("rotate y 5deg", DVec3::ZERO, DQuat::from_axis_angle(DVec3::Y, 5.0_f64.to_radians()), 1.0),
        ("rotate y 10deg", DVec3::ZERO, DQuat::from_axis_angle(DVec3::Y, 10.0_f64.to_radians()), 1.0),
        ("scale 0.98", DVec3::ZERO, DQuat::IDENTITY, 0.98),
        ("scale 1.02", DVec3::ZERO, DQuat::IDENTITY, 1.02),
        ("scale 1.05", DVec3::ZERO, DQuat::IDENTITY, 1.05),
        ("scale 1.10", DVec3::ZERO, DQuat::IDENTITY, 1.10),
        ("scale 0.95", DVec3::ZERO, DQuat::IDENTITY, 0.95),
        (
            "translate +z 0.3 & rotate z 10 & scale 1.02",
            DVec3::new(0.0, 0.0, 0.3),
            DQuat::from_axis_angle(DVec3::Z, 10.0_f64.to_radians()),
            1.02,
        ),
    ];
    let _ = PI;
    for (name, t, r, s) in cases {
        let p = CrownPlacement {
            origin: base.origin + r * (s * (base.origin - base.origin)) + t,
            occlusal: r * base.occlusal,
            mesial: r * base.mesial,
            scale: base.scale * s,
        };
        let t0 = Instant::now();
        match build_crown(
            &inner,
            &template.mesh,
            &template.cervical,
            p,
            &CrownParams::new(1.0, 0.6),
        ) {
            Ok(c) => {
                let (min, max) = bounds(&c.mesh);
                println!(
                    "OK   {:<42} {:>5.0} ms tris={} thick={:.3} closed={} z={:.2}..{:.2} x={:.2}..{:.2} y={:.2}..{:.2}",
                    name,
                    t0.elapsed().as_secs_f64() * 1000.0,
                    c.mesh.triangle_count(),
                    c.report.min_thickness,
                    c.mesh.is_closed(),
                    min.z,
                    max.z,
                    min.x,
                    max.x,
                    min.y,
                    max.y
                );
            }
            Err(e) => {
                println!(
                    "FAIL {:<42} {:>5.0} ms err={}",
                    name,
                    t0.elapsed().as_secs_f64() * 1000.0,
                    e
                );
            }
        }
    }
}
