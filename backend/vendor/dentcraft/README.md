# DentCraft 算法源码

本目录收录 Aibo 使用的六个 Rust crate。上游为 [elnajar1/DentCraft](https://github.com/elnajar1/DentCraft)，版本为 `0.2.1`，对应提交 [`cdb0d99386652559407747705df1bcc3b33b0536`](https://github.com/elnajar1/DentCraft/tree/cdb0d99386652559407747705df1bcc3b33b0536)。

版权归 Dr. Mahmoud ElNajar 和 DentCraft 贡献者所有。上游采用 [MIT](LICENSE-MIT) 或 [Apache-2.0](LICENSE-APACHE) 许可，原始声明见 [NOTICE](NOTICE)。本目录没有收录上游的品牌素材、桌面应用、渲染器或病例。

## 与上游的差异

- 将 `crates/` 下的 `dentcraft-anatomy`、`dentcraft-case`、`dentcraft-design`、`dentcraft-io`、`dentcraft-mesh` 和 `dentcraft-workflow` 直接放入本目录。保留各模块的算法源码、示例及几何测试。
- [工作区清单](Cargo.toml) 调整成员和相对路径，移除未引入的 `dentcraft-render` 和 `dentcraft-mcp` 引用。
- 排除依赖 GPU 的 `dentcraft-anatomy/tests/preview.rs`，并从[对应清单](dentcraft-anatomy/Cargo.toml) 去掉专为该测试使用的 `dentcraft-render` 和 `image` 开发依赖。
- [inner.rs](dentcraft-design/src/inner.rs) 公开生成前检查，和内表面共用超限判定。[margin_overhang.rs](dentcraft-design/src/margin_overhang.rs) 允许回传超限采样位置。[polygon.rs](dentcraft-design/src/polygon.rs) 对射线交点和最近边查询增加索引，并以逐边遍历核对结果。详见[就位道集成报告](../../../docs/就位道与内冠生成检查.md)。
- [inner.rs](dentcraft-design/src/inner.rs) 增加可选轴向补偿并再次校验间隙。[contacts.rs](dentcraft-design/src/contacts.rs) 支持额外的单向净距约束，保留原来的三项接触测量和安全检查。原始接口默认关闭这两项扩展。球头包络和邻牙倒凹投影位于 [Aibo 内核](../../core/src/api/manufacturing.rs)。升级时复核上述差异并保留原始许可及版权声明。
- [bvh.rs](dentcraft-mesh/src/bvh.rs) 增加了包围盒查询和拓扑不变时的局部更新。最近点查询按中位分割树的深度上限使用栈空间，保留等距面的遍历顺序。[contacts.rs](dentcraft-design/src/contacts.rs) 在三角面顶点复用本轮已测量的距离和梯度。升级后请核对局部更新与完整重建的查询结果、接触优化前后的采样一致性，并保留原始许可及版权声明。
- [crown.rs](dentcraft-design/src/crown.rs) 公开原有的 `face_samples`，供 Aibo 在雕刻后使用与接触适配一致的三角面采样复核邻牙倒凹。采样规则保持不变。
- [bvh.rs](dentcraft-mesh/src/bvh.rs) 的 `refit_and_visit_leaf_pairs` 复用局部更新标记，成对遍历相交的叶节点。调用方继续检查精确面包围盒和三角形相交。升级时以原逐面查询核对移动与固定、移动与移动的候选对，并验证提前返回后标记已清除。
- 本目录的 `Cargo.lock` 用于单独测试这六个库。Aibo 构建使用 [backend/core/Cargo.lock](../../core/Cargo.lock)。

## 验证和升级

从 Aibo 根目录运行 `npm run test:vendor` 验证算法库。运行 `npm run test:core`、`npm run build:core` 和 `npm test` 验证应用与这些库的集成。

升级时，在单独分支上选择明确的上游提交，比较上述六个目录、工作区清单和许可文件。按需同步更新，复核新依赖及这里记录的差异，再更新提交号和两份锁文件。使用 `cargo tree --manifest-path backend/core/Cargo.toml --locked` 检查六个模块均来自本目录。应用专用逻辑优先放在 [backend/core](../../core/)，以便后续核对上游变化。
