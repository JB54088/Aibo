# Aibo · 艾珀牙科 CAD 工作台

**查找算法**请打开[算法源码索引](docs/算法源码索引.md)，按功能定位牙冠变形、就位道、内冠、牙模和代型的实现。最近新增的 [ARAP 与余切拉普拉斯求解器](backend/core/src/api/brush/arap.rs) 位于艾珀 Rust 核心。

Aibo 是一个在浏览器中运行的单冠设计与牙科打印模型工作台。可以导入 STL、PLY 和 OBJ 模型，编辑边缘线、生成牙冠、检查咬合并导出结果。初次体验可在「设计需求」中选择牙号，再点击「双颌示例」。

**拖动牙尖、牙嵴或咬合面**时，进入「冠编辑 → 变形 → 局部变形」。平移和沿咬合向升降时，ARAP 保持中央形态，RBF 引导过渡区域柔性跟随。旋转和缩放也在这里。青色显示移动区，蓝色显示过渡区。见[局部变形的求解与测试](docs/牙冠保形变形第二阶段.md)。

**编辑牙冠**时，「冠编辑 → 雕刻」提供添加、去除、光滑和平滑。「光滑」减弱局部细小起伏，「平滑」自动识别平缓处和高曲率特征并调节处理强度。点击「冠编辑」标题旁的设置图标可调节硬度和衰减、涂抹保护区或优化局部网格。导入冠若未识别内冠分区，请避开内壁和颈缘并复核厚度。见[自由雕刻操作与实测](docs/牙冠自由雕刻与草稿.md)。

**牙冠已生成但配套牙模未显示**时，展开「牙模检查与调整」查看两颌的进度和失败原因。计算模块启动中断会自动重连一次。仍失败时可单独重试该颌。工作台更新后请先保存修改，再用「打开新版」进入新页面。额外代型与原牙弓位置重合，默认隐藏，可在图层里单独显示。

**[导入已有 AI 牙冠](docs/导入已有AI牙冠.md)** 时，在「设计需求」点击「导入 AI 病例」并选择一个病例文件夹。核对目标牙位后可直接雕刻，修改处方不会重新生成已有冠。双颌病例可保存原冠、配套扫描、分牙、当前编辑和可恢复的操作记录。

**继续上次雕刻**时，先点击「保存病例」或编辑页的保存按钮，再从同一浏览器、同一站点的「设计需求 → 本机草稿」继续编辑。普通单冠草稿不保存上下颌和撤销历史。牙模按设计需求重新计算，请另行导出 STL 留存几何。

**只做牙模**时，在「设计需求 → 3D 模型」导入 STL、PLY、OBJ 或选择单个病例文件夹。核对上下颌文件，点击「生成一体牙模」，无需选择牙号。此入口按原始口扫的完整范围生成。

**彩色口扫**可直接用「选择口扫文件夹」。工作台自动配对同组上下颌，读取 PLY 内嵌的 8 位 RGB 或同目录的同名 `.ply.png`。牙冠设计与牙模预览保留口扫表面颜色，导出的 STL 只含几何。详见[导入和颜色说明](docs/打印模型.md#口扫文件夹与颜色)。

**联合设计**时，选择牙号、打印范围、底座、结构、壁厚和代型。导入口扫，确认边缘线并生成单冠，在「影像数据」窗口分层查看牙冠、牙模和代型。配套牙模会同步预备体修整。点「调整」可启用[自适应分割和局部可变宽度开沟](docs/打印模型.md#自适应分割与动态就位)，演示牙冠沿就位轴移动，定位首次接触和终点重叠。用「数据下载」分别导出。工作台地址加 `?demo=models` 可直接体验 26 号牙合成病例，加 `?module=model-builder` 进入牙模参数页。详见[联合设计操作和验证报告](docs/打印模型.md)。

生成前如果提示悬突超限，可在「数据修整 → 就位道编辑」查看倒凹图和超限点，使用「按边缘线优化就位道」或手动设置方向，再重新检测。见[算法集成与 26 号牙复测报告](docs/就位道与内冠生成检查.md)。

单冠生成读取当前牙位的设计需求。切削模式按车针半径估算内表面补偿，打印模式停用车针。生成后可在「设计需求与生成核查」查看邻牙限位、代型开沟净距与配套模型范围。见[参数说明与验证步骤](docs/设计需求与工作台.md#参数如何生效)。

## 前端与后端

| 目录 | 职责 | 主要入口 |
| --- | --- | --- |
| [frontend/](frontend/) | React、TypeScript、Three.js 界面和 Web Worker | [App.tsx](frontend/src/App.tsx) · [功能模块](frontend/src/features/) · [算法客户端](frontend/src/services/coreClient.ts) |
| [backend/](backend/) · [core/](backend/core/) | Rust 几何算法、WASM 接口、原生测试和示例生成器 | [lib.rs](backend/core/src/lib.rs) · [api.rs](backend/core/src/api.rs) |
| [backend/vendor/dentcraft/](backend/vendor/dentcraft/) | 随仓库提供的六个 DentCraft 算法库 | [上游版本与许可](backend/vendor/dentcraft/README.md) |
| [scripts/](scripts/) | 前后端构建与预览检查 | [预览构建判断](scripts/preview-build.mjs) |
| [tests/](tests/) | 跨层集成、浏览器验收和历史脚本 | [测试说明](tests/README.md) |

按功能查看前端源码可直接进入[病例与设计需求](frontend/src/features/cases/)、[数据修整与边缘线](frontend/src/features/margin-editor/)、[冠编辑](frontend/src/features/crown-editor/)、[检测与咬合](frontend/src/features/inspection/)或[牙模与代型](frontend/src/features/model-builder/)。各模块对应的后端算法见[源码索引](docs/算法源码索引.md)。

当前版本在浏览器的 Web Worker 内运行 Rust 编译生成的 WASM，无需单独启动 API 服务。开发服务器默认使用 5174 端口。生产构建可以静态部署。

## 快速开始

准备 Node.js 22.18 或以上版本（推荐 24）、Rust stable 和 `wasm-pack`。可用 Git 克隆项目，也可下载 ZIP 并解压，进入项目根目录后从 `rustup target add` 开始执行。首次构建通常需要联网获取 npm 包和 crates.io 依赖。在 Windows 上还需要可用的 Rust 链接工具。

```bash
git clone https://github.com/JB54088/Aibo.git
cd Aibo
rustup target add wasm32-unknown-unknown
cargo install wasm-pack --version 0.15.2 --locked
npm run setup
npm run dev
```

已安装 `wasm-pack` 时可跳过安装命令。[计算核心](backend/core/Cargo.toml) 通过相对路径编译仓库内的 DentCraft 源码。构建时无需单独下载 DentCraft，也无需访问其 Git 仓库。

## 构建和测试

以下命令从仓库根目录执行。

| 命令 | 用途 |
| --- | --- |
| `npm run setup` | 首次安装前端依赖并生成 WASM |
| `npm run build:backend` 或 `npm run build:core` | 修改 Rust 后生成 `frontend/generated/wasm/` |
| `npm run dev` | 启动前端开发服务 |
| `npm run build:frontend` 或 `npm run build` | 检查 TypeScript 并生成 `frontend/dist/` |
| `npm run build:all` | 顺序构建 Rust WASM 与前端 |
| `npm run preview -- --host 127.0.0.1` | 在本机预览生产构建，默认端口为 4174 |
| `npm run test:backend` 或 `npm run test:core` | 运行 Aibo 计算核心的 Rust 原生测试 |
| `npm run test:refit` | 验证[调整间距与保留雕刻](docs/设计需求与工作台.md)及导出重载 |
| `npm run test:builder` | 使用已构建的打印模型 Worker 验证实心、空心、蜂窝、范围、代型和 STL |
| `npm run test:vendor` | 单独运行六个 DentCraft 算法库的测试 |
| `npm test` | 使用已生成的 WASM 构建前端，运行前端测试和工作台集成验证 |
| `npm run test:frontend` · `npm run test:integration` | 构建后分别运行前端测试和跨层集成测试 |
| `npm run test:e2e` | 使用本机浏览器验证牙冠与牙模联合设计，见[环境准备](tests/README.md) |

Windows 完成 `npm run setup` 后，可以双击 [启动牙科工作台.cmd](启动牙科工作台.cmd)。它和 `npm run preview` 使用[同一启动脚本](frontend/scripts/preview.mjs)，会检查构建产物与源码的修改时间。首次启动请保留运行服务的窗口。再次双击会复用同一服务，调用默认浏览器后显示地址，提示窗口约 10 秒后关闭。若浏览器未自动弹出，可直接打开 [本机工作台](http://127.0.0.1:4174/)。端口被其他服务占用时，可明确指定 `npm run preview -- --port 4180 --open`。

如复制文件时保留了原时间戳，请执行 `npm run build:all` 重建。部署时保留完整的 `frontend/dist/`，其中 `licenses/dentcraft/` 包含上游许可与声明。

## 文档和数据

- [工作台操作与参数](docs/设计需求与工作台.md) · [动态咬合](docs/动态咬合.md) · [架构与调用关系](docs/architecture.md)
- [模拟样本及生成方式](fixtures/README.md) · [构建脚本](scripts/) · [测试说明](tests/README.md) · [旧版工作台验收记录](docs/旧版工作台与验收.md)
- [提交与分支约定](CONTRIBUTING.md)

仓库样本由程序生成，仅用于演示和测试。请将真实病例保存在项目外或本地 `scratch/` 中。不要将病例、含身份信息的截图或设计单提交到公开仓库。
