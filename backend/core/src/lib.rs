//! 艾珀牙科 CAD — 算法 WASM 核心。
//!
//! 这一层是 React/Three.js 前端与 DentCraft 几何算法之间的唯一桥。
//! 前端只看到扁平的 `wasm-bindgen` 导出函数，不关心内部是哪个 crate 做的。

mod api;
mod intersections;
pub mod model_builder;

use wasm_bindgen::prelude::*;

/// 模块初始化：安装 panic hook，让 Rust panic 以可读信息出现在浏览器控制台。
#[wasm_bindgen(start)]
pub fn start() {
    console_error_panic_hook::set_once();
}

/// 核心版本号（由 Cargo.toml 注入）。
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// 连通性自检：前端在启动 Worker 后调用，确认 WASM 已加载且可执行。
/// 返回 `pong:<ms>`，`ms` 由前端传入（用于确认参数往返不丢失）。
#[wasm_bindgen]
pub fn ping(ms: f64) -> String {
    format!("pong:{ms}")
}

/// 返回核心所依赖的 DentCraft 算法 crate 版本清单（用于界面「关于」页展示）。
#[wasm_bindgen]
pub fn algorithm_stack() -> String {
    "dentcraft-mesh, dentcraft-io, dentcraft-case, dentcraft-design, dentcraft-anatomy, dentcraft-workflow"
        .to_string()
}

// Keep the public crate and wasm-bindgen exports stable across submodules.
pub use api::*;
