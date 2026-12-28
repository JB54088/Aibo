# Rust 几何核心

查看[算法源码索引](../../docs/算法源码索引.md)，可以从工作台操作追踪到对应的 Rust 函数。牙冠局部变形由 [brush.rs](src/api/brush.rs) 选择曲面范围，[deformation.rs](src/api/brush/deformation.rs) 建立约束，[arap.rs](src/api/brush/arap.rs) 和 [factor.rs](src/api/brush/factor.rs) 求解。

`aier-core` 可编译为原生 Rust 库和供浏览器使用的 WASM。[Cargo.toml](Cargo.toml) 引用本仓库的 [DentCraft](../vendor/dentcraft/)，无需额外克隆上游仓库。

- [api.rs](src/api.rs) 提供牙冠设计、编辑和导入接口。[api/](src/api/) 按 Rust 模块规则组织子模块，包括笔刷、接触、质量和制造参数检查。
- [api/tools.rs](src/api/tools.rs) 负责编辑与测量。[review.rs](src/api/tools/review.rs) 处理冠形复核，[survey.rs](src/api/tools/survey.rs) 处理就位道及倒凹分析。
- [model_builder/mod.rs](src/model_builder/mod.rs) 提供单颌打印模型接口，子模块覆盖扫描清理、定向、预备体同步、底座、裁剪与距离场。代型布尔运算和连续就位检测位于[牙模 Worker 使用的几何模块](../../frontend/src/features/model-builder/geometry/)。

在仓库根目录执行以下命令。

```bash
npm run test:core
cargo check --manifest-path backend/core/Cargo.toml --release --examples --locked
npm run build:core
```

生成的 `frontend/generated/wasm/` 包含 JavaScript 绑定、TypeScript 声明和 WASM 二进制。更新接口后重新生成并运行根目录 `npm test`。
