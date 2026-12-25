# 工作台测试

在仓库根目录按[快速开始](../README.md#快速开始)准备工具链并运行 `npm run setup`。下列验证使用仓库中的[合成样本](../fixtures/)，无需真实病例。

| 范围 | 命令 | 说明 |
| --- | --- | --- |
| [Rust 核心](../backend/core/tests/) | `npm run test:core` | 运行 Rust 单元和集成测试 |
| [前端](../frontend/tests/) | `npm run test:frontend` | 运行界面逻辑、几何及 Worker 测试 |
| [跨层验证](integration/) | `npm run test:integration` | 验证打印模型、处方、牙位、笔刷、工作台及就位路径 |
| [浏览器验收](e2e/) | `npm run test:e2e` | 实际操作联合设计页面并校验 STL 下载 |
| [旧版脚本](legacy/) | 不计入当前测试 | 仅供查阅旧界面操作过程 |

`npm test` 会先构建前端，再运行前端测试和跨层验证。单独运行这两组测试前，先执行 `npm run build` 以更新生产 Worker。修改 Rust 后请先运行 `npm run build:core`。例如，可从根目录执行 `node tests/integration/verify-target.mjs 26 46` 复查指定牙位。

## 可选浏览器验收

准备本机 Edge 后，先在一个终端运行 `npm run build` 和 `npm run preview -- --host 127.0.0.1`。在另一个 PowerShell 终端从仓库根目录执行以下命令。若预览服务选择了不同的端口，请使用它输出的本机地址。

```powershell
npm.cmd install --prefix artifacts/browser --no-save --package-lock=false playwright-core
$env:NODE_PATH = (Resolve-Path 'artifacts/browser/node_modules').Path
npm.cmd run test:e2e -- http://127.0.0.1:4174/
```

验收脚本默认调用 Edge，可通过 `AIBO_BROWSER` 设置本机已安装的 Chromium 浏览器通道。浏览器测试依赖单独安装在本地 `artifacts/`，不加入应用依赖。
