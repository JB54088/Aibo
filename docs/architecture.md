# 「艾尔」牙科 CAD — 架构方案（已确认）

## 目标
将 DentCraft 改造为独立品牌的网页端 AI 牙冠设计系统。

## 分层

| 层 | 技术 | 说明 |
|----|------|------|
| 界面 | React + TypeScript + Vite | 中文界面、步骤向导、参数面板 |
| 渲染 | Three.js | 3D 视口、相机交互、边缘线、雕刻笔刷、色阶 |
| 算法 | Rust → wasm32（wasm-bindgen + Web Worker） | 直接复用 DentCraft 算法 crate |
| 后端 | Rust axum（第二阶段） | 重计算 / AI / 多用户 / 存储 |

## 目录和调用关系

```text
Aibo/
├── frontend/
│   ├── src/
│   │   ├── components/   界面组件
│   │   ├── viewer/       Three.js 相机、场景和拾取
│   │   ├── lib/          设计参数、病例读取和几何计算
│   │   ├── services/     主线程与算法 Worker 通信
│   │   ├── workers/      牙冠算法和动态咬合 Worker
│   │   ├── wasm/         wasm-pack 生成的模块和类型
│   │   ├── assets/       界面图片
│   │   └── styles/       样式
│   └── tests/            前端与 Worker 测试
├── backend/
│   ├── core/             Rust 算法、原生测试和示例
│   └── server/           预留的服务端目录
├── fixtures/             前端示例、Rust 示例和验收脚本共用的模拟模型
├── scripts/              构建和验收，旧界面脚本放在 legacy/
├── artifacts/            本地日志和截图
└── docs/                 方案与验收记录
```

[App.tsx](../frontend/src/App.tsx) 通过 [CoreClient](../frontend/src/services/coreClient.ts) 把请求发给 [算法 Worker](../frontend/src/workers/worker.ts)。Worker 调用 [aier-core](../backend/core/src/lib.rs) 编译出的 WASM。动态咬合另用 [jawWorker.ts](../frontend/src/workers/jawWorker.ts) 计算。当前版本可以静态部署，无需启动独立的 HTTP API。

## 复用原则
- [Cargo.toml](../backend/core/Cargo.toml) 引用固定的 [DentCraft Git 提交](https://github.com/elnajar1/DentCraft/tree/cdb0d99386652559407747705df1bcc3b33b0536)，由 Cargo 获取并在 Cargo.lock 中锁定。
- 复用：dentcraft-mesh / case / io / design / anatomy / workflow。
- 不复用：dentcraft（egui UI）、dentcraft-render（wgpu）、旧 dentcraft-web 的 JS 近似算法。

## 第一阶段任务与验收
见[模块验收记录](module-acceptance.md)。

## 已知风险
- `dentcraft-design` 依赖 `rayon`：wasm32 编译通过，但无多线程环境下 `par_iter` 运行时可能失败。若任务 4 触发，采用 vendored 补丁（wasm 下改串行）而非改原仓。
