# 开发与提交

从最新的 `main` 创建短分支，例如 `feat/margin-editor` 或 `fix/mesh-import`。每次提交聚焦一个改动，完成验证后通过 Pull Request 合入 `main`。

| 改动范围 | 目录 | 建议的提交标题 |
| --- | --- | --- |
| 界面、场景和 Worker | `frontend/` | `fix(frontend): keep the camera pose when editing margins` |
| Rust 算法和 WASM 接口 | `backend/core/` | `feat(core): expose mesh statistics` |
| 第三方算法更新 | `backend/vendor/dentcraft/` | `build(core): update vendored DentCraft modules` |
| 跨层与浏览器测试 | `tests/integration/`、`tests/e2e/` | `test: verify combined model exports` |
| 使用说明和测试记录 | `docs/` | `docs: explain the sample workflow` |

前端按[功能模块](frontend/README.md)组织。专用组件、样式和逻辑放在 `frontend/src/features/` 的对应模块中，共用控件放在 `frontend/src/components/`。牙模功能从 `model-builder/index.ts` 引入。Rust 单冠和编辑工具按 `backend/core/src/api/` 子模块组织，打印模型核心位于 `backend/core/src/model_builder/`。各层的独立测试留在 `frontend/tests/` 和 `backend/core/tests/`。详见[架构说明](docs/architecture.md)。

首次开发按 [README](README.md) 安装依赖并生成 WASM。修改 Rust 后先运行 `npm run test:core` 和 `npm run build:core`。修改前端或跨层接口后运行 `npm test`。只修改文档时检查相关链接和命令即可。

升级 DentCraft 时请遵循[来源及升级说明](backend/vendor/dentcraft/README.md)，保留上游版权和许可文件，并运行 `npm run test:vendor`。

提交前用 `git diff --cached --stat` 核对文件范围。依赖变更应带上相应的 `frontend/package-lock.json` 或 `backend/core/Cargo.lock`。不要提交 `frontend/generated/`、`frontend/dist/`、`target/`、密钥、真实病例和本机报告。新增演示样本时，请说明生成方法，并逐个检查需要加入版本管理的文件。
