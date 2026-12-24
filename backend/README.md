# Aibo 后端与计算核心

当前版本将 [core/](core/) 编译为 WebAssembly，在浏览器的 [Worker](../frontend/src/workers/worker.ts) 中执行。[server/](server/) 为未来的 HTTP API 预留，当前没有单独的服务进程或数据库。

| 位置 | 内容 |
| --- | --- |
| [core/src/lib.rs](core/src/lib.rs) | 模块初始化、版本和导出入口 |
| [core/src/api.rs](core/src/api.rs) | 网格读取、边缘线与牙冠设计接口 |
| [core/src/tools.rs](core/src/tools.rs) | 网格编辑、检测、变形与导出 |
| [core/src/patch_fit.rs](core/src/patch_fit.rs) | 局部网格适配 |
| [core/examples/](core/examples/) | 模拟样本生成器与算法验证程序 |
| [core/tests/](core/tests/) | Rust 集成测试 |

从仓库根目录执行 `npm run test:core` 运行原生测试，执行 `npm run build:core` 生成前端模块。也可以单独运行以下 Rust 命令。

```bash
cargo test --manifest-path backend/core/Cargo.toml --release --locked --lib --tests
cargo run --manifest-path backend/core/Cargo.toml --release --locked --example probe_dentition
```

[Cargo.toml](core/Cargo.toml) 和 [Cargo.lock](core/Cargo.lock) 固定上游 DentCraft 版本。更新时同步检查六个 crate 的版本，并重新验证 WASM 与前端的调用关系。
