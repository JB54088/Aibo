# 工作台测试

在仓库根目录按[快速开始](../README.md#快速开始)准备工具链并运行 `npm run setup`。下列验证使用仓库中的[合成样本](../fixtures/)，无需真实病例。

| 范围 | 命令 | 说明 |
| --- | --- | --- |
| [Rust 核心](../backend/core/tests/) | `npm run test:core` | 运行 Rust 单元和集成测试 |
| [前端](../frontend/tests/) | `npm run test:frontend` | 运行界面逻辑、几何及 Worker 测试 |
| [跨层验证](integration/) | `npm run test:integration` | 验证打印模型、处方、牙位、笔刷、工作台及就位路径 |
| [牙冠保形变形](integration/verify-arap.mjs) | `npm run test:sculpt` | 牙尖、牙嵴和咬合面同位移对照，轴向约束、错误回滚、STL 重载 |
| [参数重算](integration/verify-parameter-refit.mjs) | `npm run test:refit` | 26 号双颌测距、就位道余量、雕刻与解剖位移、保护权重、失败回滚、单步撤销和 STL 回读 |
| [保形变形性能](integration/benchmark-sculpt.mjs) | `npm run bench:arap` | 对 10、20、50 万面分别测首帧、复用和精算的平均值及 P95 |
| [预览服务](integration/verify-preview.mjs) | `npm run test:preview` | 使用临时端口检查重复启动、服务识别和端口冲突 |
| [浏览器验收](e2e/) | `npm run test:e2e` | 实际操作联合设计页面并校验 STL 下载 |
| [旧版脚本](legacy/) | 不计入当前测试 | 仅供查阅旧界面操作过程 |

`npm test` 会先构建前端，再运行前端测试和跨层验证。单独运行这两组测试前，先执行 `npm run build` 以更新生产 Worker。修改 Rust 后请先运行 `npm run build:core`。例如，可从根目录执行 `node tests/integration/verify-target.mjs 26 46` 复查指定牙位。

## 可选本机双颌复测

使用 `node tests/integration/verify-local-refit.mjs` 复测具有可辨认磨牙预备体的已配准双颌。环境变量 `AIBO_PAIR` 指向含唯一 UpperJaw.ply 和 LowerJaw.ply 后缀文件的文件夹，`AIBO_TOOTH` 指定磨牙牙位。自动定位不明确时可通过 `AIBO_PICK` 传入已核对的扫描坐标，格式为 `x,y,z`。请勿提交病例、选点或本机路径。

脚本在内存中导出 STL 并比较调整目标前后的雕刻位移。测试通过表示几何操作和约束检查正常运行。结果中的接触偏差、动态干涉及投影缺失仍须单独复核。

## 可选浏览器验收

配准口扫联合设计可在准备好下方浏览器依赖后运行 `npm run test:paired-print`。环境变量 `AIBO_PAIR` 指向包含上下颌的病例目录，`AIBO_TOOTH` 指定牙位。选取能自动定位并支持额外代型的病例。脚本仅允许访问本机预览。可按需启用以下复测。

- `AIBO_VARIANTS=1` 依次验证全颌蜂窝、实心带底座、可拆卸代型、半颌、局部、全颌空心与恢复原方案，检查图层和最终四份 STL。
- `AIBO_REBUILD=1` 在临时端口使用隔离的前端构建副本，页面打开后替换资源文件名，检查原页面能否继续使用对应的牙模计算文件。工作台仅为本机预览在内存保留最近两次打开的静态资源，不缓存口扫数据。
- `AIBO_RETRY=1` 让第一次牙模 Worker 请求返回 503，验证启动重试。几何数据和网格核查仍使用真实 Worker。

准备本机 Edge 后，先在一个终端运行 `npm run build` 和 `npm run preview -- --host 127.0.0.1`。在另一个 PowerShell 终端从仓库根目录执行以下命令。若启动时用 `--port` 指定了其他端口，请相应调整测试地址。

```powershell
npm.cmd install --prefix artifacts/browser --no-save --package-lock=false playwright-core
$env:NODE_PATH = (Resolve-Path 'artifacts/browser/node_modules').Path
npm.cmd run test:e2e -- http://127.0.0.1:4174/
```

脚本统计 Worker 收到的设计、开沟核查、上下颌生成和装配消息，并比较雕刻后开关开沟前后的牙冠 STL。仅变更开沟应保留对颌，且雕刻后只需把变动的牙冠传给同一装配 Worker。

验收脚本默认调用 Edge，可通过 `AIBO_BROWSER` 设置本机已安装的 Chromium 浏览器通道。浏览器测试依赖单独安装在本地 `artifacts/`，不加入应用依赖。
