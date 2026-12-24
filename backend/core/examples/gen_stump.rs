//! 生成 DentCraft 自带的参数化预备体 STL（开发 / 验收测试数据）。
//!
//! 用法：cargo run --example gen_stump -- <输出路径.stl>

use dentcraft_design::{prepared_tooth, ToothParams};
use dentcraft_io::write_stl_binary;

fn main() {
    let out = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "prepared-tooth.stl".to_string());
    let die = prepared_tooth(&ToothParams::default()).expect("generate prepared tooth");
    let bytes = write_stl_binary(&die.mesh);
    std::fs::write(&out, &bytes).expect("write stl");
    let bounds = die.mesh.bounds().expect("bounds");
    println!(
        "wrote {out}: {} tris, {} verts",
        die.mesh.triangle_count(),
        die.mesh.vertex_count()
    );
    println!("axis = {:?}", die.axis);
    println!("bounds min = {:?}", bounds.min);
    println!("bounds max = {:?}", bounds.max);
}
