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

[Cargo.toml](core/Cargo.toml) 通过相对路径引用 [vendor/dentcraft/](vendor/dentcraft/) 中的六个算法库。应用改动放在 `core/`，第三方源码及对应许可保存在 `vendor/`。升级前请查看[版本记录和更新步骤](vendor/dentcraft/README.md)。从仓库根目录执行 `npm run test:vendor` 可独立测试这六个库。
