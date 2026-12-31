# 艾珀计算后端

[core/](core/) 包含自研 Rust 代码和 WASM 接口，[vendor/dentcraft/](vendor/dentcraft/) 保存六个上游 Rust 算法库及其许可。当前版本由浏览器 Worker 执行计算，无独立 HTTP 服务、数据库或服务器启动步骤。

| 位置 | 职责 |
| --- | --- |
| [core/src/lib.rs](core/src/lib.rs) | 初始化、版本和公共导出 |
| [core/src/api.rs](core/src/api.rs) 与 [api/](core/src/api/) | 导入、边缘线、单冠设计和编辑 |
| [core/src/model_builder/](core/src/model_builder/) | 打印模型、底座、裁剪、内腔和网格核查 |
| [core/src/intersections.rs](core/src/intersections.rs) | 公用三角面相交检测 |
| [core/tests/](core/tests/) 与 [core/examples/](core/examples/) | 原生集成测试、模拟样本和算法验证 |
| [vendor/dentcraft/](vendor/dentcraft/) | 通过 Cargo 相对路径引用的第三方代码 |

从仓库根目录运行 `npm run test:backend` 和 `npm run build:backend`。原来的 `test:core` 和 `build:core` 命令仍可使用。详见[核心模块与命令](core/README.md)。上游代码更新请遵照[版本记录和更新步骤](vendor/dentcraft/README.md)。`npm run test:vendor` 可独立测试这六个库。

工作台当前的牙冠通信入口是 [CoreClient](../frontend/src/services/coreClient.ts)。
