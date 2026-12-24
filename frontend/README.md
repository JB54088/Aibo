# Aibo 前端

React 和 Three.js 负责界面、三维场景和交互。算法在 Web Worker 中运行。首次启动前按[根目录说明](../README.md)安装依赖并生成 WASM。

| 位置 | 内容 |
| --- | --- |
| [src/App.tsx](src/App.tsx) | 设计流程和工作台状态 |
| [src/components/](src/components/) | 牙位图、参数面板、视口和工具栏 |
| [src/viewer/](src/viewer/) | 相机、场景和三维拾取 |
| [src/lib/](src/lib/) | 参数、病例解析、边缘线和咬合计算 |
| [src/services/](src/services/) | 主线程和算法 Worker 的通信接口 |
| [src/workers/](src/workers/) | WASM 调用和动态咬合计算 |
| [src/assets/](src/assets/)、[src/styles/](src/styles/) | 图片和界面样式 |
| [tests/](tests/) | 前端及生产 Worker 测试 |

进入 `frontend/` 后可用 `npm run dev` 启动开发服务。运行 `npm run build` 后再执行 `npm test`，Worker 测试需要读取构建结果。集成验证使用仓库根目录的 `npm test`。

`src/wasm/` 由 [Rust 核心](../backend/core/) 生成，修改接口后请在仓库根目录执行 `npm run build:core`。
