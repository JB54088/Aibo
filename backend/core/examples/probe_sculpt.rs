//! 原生探测：牙冠外表面顶点厚度分布、雕刻笔刷位移的厚度/折叠约束、性能。
//! 用法：cargo run --release --example probe_sculpt -- <prepared-tooth.stl> [tooth=46]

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
    let code: u8 = std::env::args()
        .nth(2)
        .and_then(|s| s.parse().ok())
        .unwrap_or(46);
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
    let inner_params = InnerSurfaceParams {
        cement_gap: 0.05,
        margin_seal_width: 0.8,
        grid_step: 0.08,
        ..InnerSurfaceParams::default()
    };
    let inner = inner_surface(&mesh, &region, &margin.points, axis, &inner_params).expect("inner");
    let params = CrownParams::new(1.0, 0.6);
    let fdi = Fdi::new(code).unwrap();
    let template = crown(fdi, &ShapeParams::default());
    let placement = auto_placement(&inner, &template.mesh, &template.cervical, inner.axis, None);
    let built = build_crown(&inner, &template.mesh, &template.cervical, placement, &params).expect("build");
    println!(
        "built: {} verts, {} tris, outer_offset {}, report min_t {:.4}, closed {}",
        built.mesh.vertex_count(),
        built.mesh.triangle_count(),
        inner.mesh.positions.len(),
        built.report.min_thickness,
        built.mesh.is_closed()
    );

    let offset = inner.mesh.positions.len();
    let outer_count = built.mesh.positions.len() - offset;
    let inner_bvh = Bvh::build(&inner.mesh);
    let inner_axis = inner.axis.normalize_or_zero();
    let t0 = Instant::now();
    let mut thickness = vec![0.0f64; outer_count];
    let mut min_t = f64::INFINITY;
    let mut min_i = 0usize;
    for i in 0..outer_count {
        let p = built.mesh.positions[offset + i];
        if let Some(c) = inner_bvh.closest_point(&inner.mesh, p) {
            thickness[i] = c.distance;
            if c.distance < min_t {
                min_t = c.distance;
                min_i = i;
            }
        }
    }
    println!(
        "vertex min thickness {:.4} at outer#{min_i} ({:?}), per-vertex queries took {:.0} ms",
        min_t,
        built.mesh.positions[offset + min_i],
        t0.elapsed().as_secs_f64() * 1000.0
    );
    let mut sorted = thickness.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap());
    println!(
        "quantiles: p0={:.4} p1={:.4} p5={:.4} p50={:.4} p95={:.4}",
        sorted[0],
        sorted[outer_count / 100],
        sorted[outer_count / 20],
        sorted[outer_count / 2],
        sorted[outer_count * 95 / 100]
    );

    // 边缘线折线（内表面边界顶点）
    let margin_poly: Vec<DVec3> = inner
        .boundary
        .iter()
        .map(|&v| inner.mesh.positions[v as usize])
        .collect();
    // 每个外冠顶点到边缘线折线的距离
    let mut dist_margin = vec![f64::INFINITY; outer_count];
    for i in 0..outer_count {
        let p = built.mesh.positions[offset + i];
        let mut best = f64::INFINITY;
        for seg in margin_poly.windows(2) {
            let a = seg[0];
            let b = seg[1];
            let e = b - a;
            let t = ((p - a).dot(e) / e.length_squared().max(1e-18)).clamp(0.0, 1.0);
            let d = p.distance(a + e * t);
            if d < best {
                best = d;
            }
        }
        dist_margin[i] = best;
    }
    for th in [0.2, 0.4, 0.6, 0.8, 1.0, 1.5, 2.0] {
        let cnt = dist_margin.iter().filter(|&&d| d < th).count();
        println!("outer verts with dist-to-margin < {th} mm: {cnt}");
    }
    let low_near_margin = (0..outer_count)
        .filter(|&i| thickness[i] < 0.12 && dist_margin[i] < 1.0)
        .count();
    println!("verts with thickness<0.12 and dist_margin<1.0: {low_near_margin}");

    // 模拟雕刻：在 46 咬合面某点沿 +Z 推 0.6mm，观察受影响范围与折叠/厚度约束触发。
    let top = built.mesh.positions[offset..]
        .iter()
        .copied()
        .max_by(|a, b| a.z.partial_cmp(&b.z).unwrap())
        .unwrap();
    let hit = top;
    let radius = 1.5;
    let delta = DVec3::new(0.0, 0.0, 0.6);
    let mut moved = 0usize;
    let mut clamped = 0usize;
    let mut skipped_locked = 0usize;
    let mut positions = built.mesh.positions.clone();
    for i in 0..outer_count {
        let p = built.mesh.positions[offset + i];
        if dist_margin[i] < 1.0 {
            if p.distance(hit) < radius {
                skipped_locked += 1;
            }
            continue;
        }
        let d = p.distance(hit);
        if d >= radius {
            continue;
        }
        let t = d / radius;
        let w = (1.0 - t * t).powi(2);
        if w * delta.length() < 1e-6 {
            continue;
        }
        let target = p + delta * w;
        moved += 1;
        let th = inner_bvh.closest_point(&inner.mesh, target).map(|c| c.distance).unwrap_or(0.0);
        if th < params.min_wall {
            clamped += 1;
        }
        positions[offset + i] = target;
    }
    // 折叠检查
    let mut flips = 0usize;
    for tri in &built.mesh.triangles {
        if tri.iter().any(|&v| v as usize >= offset) {
            let a = tri.map(|v| positions[v as usize]);
            let b = tri.map(|v| built.mesh.positions[v as usize]);
            let ca = (a[1] - a[0]).cross(a[2] - a[0]);
            let cb = (b[1] - b[0]).cross(b[2] - b[0]);
            if ca.dot(cb) <= 0.0 {
                flips += 1;
            }
        }
    }
    println!(
        "simulated push: hit={:?}, radius {radius}, affected {moved}, locked-near {skipped_locked}, below-min-wall {clamped}, flipped faces {flips}",
        hit
    );
}
