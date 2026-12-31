# 艾珀前端

React、TypeScript 和 Three.js 负责界面、交互和三维显示。计算任务交给浏览器 Worker。先在仓库根目录按[快速开始](../README.md#快速开始)准备环境并运行 `npm run setup`。

| 位置 | 职责 |
| --- | --- |
| [src/App.tsx](src/App.tsx) | 病例、设计步骤和工作台状态 |
| [src/components/](src/components/) | 共享图标、视口、工作台控件和更新提示 |
| [src/features/cases/](src/features/cases/) | 导入口扫与 AI 病例、设计需求、牙位图、案例详情和本机草稿 |
| [src/features/margin-editor/](src/features/margin-editor/) | 预备体定位、就位方向、边缘线绘制与剖面 |
| [src/features/crown-editor/](src/features/crown-editor/) | 笔刷、螺丝通道、局部变形与整体变换 |
| [src/features/inspection/](src/features/inspection/) | 薄壁参考面、剖面测量、牙冠复核、邻接与动态咬合 |
| [src/features/model-builder/](src/features/model-builder/) | 配套牙模与代型，入口为 [index.ts](src/features/model-builder/index.ts) |
| [src/viewer/](src/viewer/) | 相机、场景、牙模图层和三维拾取 |
| [src/services/](src/services/) | 主线程和牙冠算法 Worker 的通信接口 |
| [src/workers/](src/workers/) | 牙冠核心、扫描颜色和动态咬合 Worker |
| [src/assets/](src/assets/)、[src/styles/](src/styles/) | 界面图片和公共样式 |
| [public/](public/) | 随应用发布的静态资源和许可 |
| [tests/](tests/) | 前端及生产 Worker 测试 |

## 牙模功能

[牙模入口](src/features/model-builder/index.ts)暴露工作台需要的图层、下载组件和病例状态。调整窗口按需加载。模块内的 `components/` 负责界面，`hooks/` 负责状态与任务调度，`geometry/` 负责网格计算，`workers/` 负责执行耗时任务，`styles/` 放模块样式。病例选项在 `casePlan.ts`，预备体同步在 `preparationSync.ts`，任务和报告类型在 `types.ts`。

## 本地开发

进入 `frontend/` 运行 `npm run dev`。预览使用 `npm run preview`，默认在 `127.0.0.1:4174` 复用本项目的已有服务。先执行 `npm run build` 再运行 `npm test`，部分测试需要读取生产 Worker。跨层验证从仓库根目录执行 `npm test`。

`generated/wasm/` 来自 [Rust 核心](../backend/core/)。切换到此目录结构或修改 Rust 后，在仓库根目录执行 `npm run build:core`。构建输出位于 `dist/`。两处目录都由工具生成，不要直接编辑。
