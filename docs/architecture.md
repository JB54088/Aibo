# 艾珀工作台架构

## 目录和边界

```text
Aibo/
├── frontend/
│   ├── src/
│   │   ├── App.tsx                 病例流程与模块协调
│   │   ├── components/             跨模块共享的工作台组件
│   │   ├── features/
│   │   │   ├── cases/              病例导入、处方、草稿与详情
│   │   │   ├── margin-editor/      预备体、就位道和边缘线
│   │   │   ├── crown-editor/       雕刻、变形和螺丝通道
│   │   │   ├── inspection/         邻接、咬合、剖面与质量复核
│   │   │   └── model-builder/      牙模、代型、装配与打印任务
│   │   ├── viewer/                 相机、三维场景和拾取
│   │   ├── services/               牙冠 Worker 客户端
│   │   ├── workers/                牙冠、口扫着色和动态咬合 Worker
│   │   ├── assets/                 界面资源
│   │   └── styles/                 公共样式
│   ├── public/                     静态资源
│   ├── tests/                      前端和 Worker 单项测试
│   ├── generated/wasm/             本地生成的 WASM 及类型
│   └── dist/                       静态部署产物
├── backend/
│   ├── core/
│   │   ├── src/api/               单冠算法及编辑工具
│   │   ├── src/model_builder/     打印模型内核
│   │   ├── tests/                 Rust 集成测试
│   │   └── examples/              示例与模拟数据生成器
│   └── vendor/dentcraft/          随仓库分发的上游代码和许可
├── tests/                         跨层集成、浏览器验收和历史脚本
├── fixtures/                      前后端共用的模拟模型
├── scripts/                       跨层构建脚本与预览构建判断
├── docs/                          操作和验证记录
└── artifacts/                     本地验证输出，不提交
```

## 调用关系

- 设计参数由[病例模块](../frontend/src/features/cases/prescription.ts)提供。专用组件和样式随功能归档。供主线程与 Worker 共用的计算代码可直接按文件导入，避免 Worker 加载 React 组件或样式。
- 单冠设计由 [App.tsx](../frontend/src/App.tsx) 通过 [CoreClient](../frontend/src/services/coreClient.ts) 请求[牙冠 Worker](../frontend/src/workers/worker.ts)。它调用 [Rust 接口](../backend/core/src/api.rs) 生成的浏览器绑定。动态咬合由 [jawWorker.ts](../frontend/src/workers/jawWorker.ts) 单独执行。
- 牙模通过[功能入口](../frontend/src/features/model-builder/index.ts)与工作台连接。[useCaseModels](../frontend/src/features/model-builder/hooks/useCaseModels.ts) 根据病例和处方调度各颌任务。[builderWorker.ts](../frontend/src/features/model-builder/workers/builderWorker.ts) 调用 [Rust 打印核心](../backend/core/src/model_builder/mod.rs) 及浏览器端 Manifold 完成裁剪、实体生成和检查。
- [fitWorker.ts](../frontend/src/features/model-builder/workers/fitWorker.ts) 对当前牙冠、牙模和代型分别进行终点重叠与连续就位检查。预览控件在主线程运行。参考[打印模型](打印模型.md)。
- 以上计算都在本机浏览器运行。生产部署使用完整的 `frontend/dist/`，不需要单独启动 API 服务。浏览器按毫米处理模型，牙模与原始扫描通过刚体变换对齐。

## 几何结果的复用与失效

- [口扫网格](../backend/core/src/api.rs)的只读快照按需计算连通分片、分片面索引、BVH 和邻接。合并、局部提取及编辑后创建新快照，原始扫描仍可用于对颌检测。
- [按颌任务](../frontend/src/features/model-builder/archJob.ts)比较文件身份、牙位、真实生效的选项、边缘线及预备体数据。只改目标颌开沟时，Rust 根据已提交的牙冠重新核查净距，牙模 Worker 按实际变化重建。改变影响冠形的参数仍需完整设计。
- [装配检测](../frontend/src/features/model-builder/hooks/useCrownFit.ts)复用一份已验证的牙模和代型。仅当牙模任务的输出不变时才省略固定几何的传输。每次仍按当前冠面计算相交和就位路径。新任务替换未完成任务时终止旧计算，闲置一分钟或关闭工作台后释放 Worker。

## 构建与依赖

从仓库根目录运行 `npm run setup` 安装前端锁定依赖并构建 WASM。修改 Rust 后执行 `npm run build:all` 重建两个部分。前端开发、静态预览和测试命令见[根目录说明](../README.md)与[跨层测试说明](../tests/README.md)。

[Rust 核心](../backend/core/Cargo.toml)通过相对路径复用 DentCraft 的 mesh、case、io、design、anatomy 和 workflow 六个库。应用改动留在 `backend/core/`。更新上游前查看[版本和许可](../backend/vendor/dentcraft/README.md)，并在浏览器环境验证 WASM。静态部署需保留随包分发的许可与声明。
