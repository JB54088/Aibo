# 模拟模型

目录中的模型为 DentCraft 算法生成的合成几何。前端示例使用 `prepared-tooth.stl` 和 `crown-16.obj`。参数集成测试读取 `mouth-upper.ply` 和 `mouth-lower.ply`。其他格式用于导入、导出和旧版工作台验证。

下面的命令从仓库根目录执行，将另一份样本写入本地 `artifacts/samples/`，保留已提交的参考文件。不同工具链生成的浮点数据可能略有差异。

```bash
node -e "require('node:fs').mkdirSync('artifacts/samples', { recursive: true })"
cargo run --release --locked --manifest-path backend/core/Cargo.toml --example gen_stump -- artifacts/samples/prepared-tooth.stl
cargo run --release --locked --manifest-path backend/core/Cargo.toml --example gen_arch_scan -- artifacts/samples/prepared-arch.stl artifacts/samples/prepared-arch.meta.json
cargo run --release --locked --manifest-path backend/core/Cargo.toml --example gen_formats -- artifacts/samples
cargo run --release --locked --manifest-path backend/core/Cargo.toml --example gen_full_mouth -- artifacts/samples
```
