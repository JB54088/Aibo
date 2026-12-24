use aier_core::{merge_mesh, open_mesh};

mod common;

fn main() {
    let dir = std::env::args().nth(1).unwrap_or_else(|| common::FIXTURES.into());
    let up = std::fs::read(format!("{dir}/mouth-upper.ply")).unwrap();
    let lo = std::fs::read(format!("{dir}/mouth-lower.ply")).unwrap();
    let u = open_mesh(&up, "ply").expect("upper");
    let l = open_mesh(&lo, "ply").expect("lower");
    let merged = merge_mesh(&u, &l);
    println!("merged tris={} verts={} comps={}", merged.triangle_count(), merged.vertex_count(), merged.component_count());
    let json = merged.analyze_dentition();
    println!("{json}");
}
