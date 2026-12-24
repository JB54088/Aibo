//! 任务 9 算法探针：在原生环境验证 叠加 / FDI / 就位道 / 边缘线下沉 / 检测 / 冠编辑 全链路。

use aier_core::{
    CrownEditor, analyze_axis, estimate_axis, make_crown_editor, make_margin_tracer, merge_mesh,
    open_mesh, optimize_axis,
};
use glam::DVec3;

fn component_of_fdi(json: &str, fdi: u32) -> u32 {
    let key = format!("\"fdi\":{fdi},");
    let start = json.find(&key).expect("fdi in json");
    let rest = &json[start..];
    let ck = "\"component\":";
    let cs = rest.find(ck).expect("component key") + ck.len();
    let ce = rest[cs..].find(',').expect("component end");
    rest[cs..cs + ce].parse().expect("component number")
}

fn mean3(v: &[f64]) -> DVec3 {
    let n = (v.len() / 3).max(1) as f64;
    let mut s = DVec3::ZERO;
    for c in v.chunks_exact(3) {
        s += DVec3::new(c[0] as f64, c[1] as f64, c[2] as f64);
    }
    s / n
}

mod common;

fn main() {
    let dir = std::env::args()
        .nth(1)
        .unwrap_or_else(|| common::FIXTURES.into());
    let up_bytes = std::fs::read(format!("{dir}/mouth-upper.ply")).unwrap();
    let lo_bytes = std::fs::read(format!("{dir}/mouth-lower.ply")).unwrap();
    let upper = open_mesh(&up_bytes, "ply").expect("open upper");
    let lower = open_mesh(&lo_bytes, "ply").expect("open lower");
    let merged = merge_mesh(&upper, &lower);
    println!(
        "[1] merged: tris={} verts={} comps={}",
        merged.triangle_count(),
        merged.vertex_count(),
        merged.component_count()
    );
    assert_eq!(merged.component_count(), 30);

    let json = merged.analyze_dentition();
    let teeth = json.matches("\"fdi\":").count();
    let preps = json.matches("\"isPrep\":true").count();
    println!("[2] dentition: teeth={teeth} preps={preps}");
    assert_eq!(teeth, 28, "应识别 28 颗牙");
    assert_eq!(preps, 1, "应只识别 16 号一颗预备体");
    let comp16 = component_of_fdi(&json, 16);
    let stump = merged.extract_component(comp16).expect("extract 16");
    let sb = stump.bounds();
    println!(
        "[2] comp16={comp16} tris={} bounds=({:.2},{:.2},{:.2})..({:.2},{:.2},{:.2})",
        stump.triangle_count(),
        sb[0],
        sb[1],
        sb[2],
        sb[3],
        sb[4],
        sb[5]
    );
    let center = DVec3::new(
        (sb[0] + sb[3]) * 0.5,
        (sb[1] + sb[4]) * 0.5,
        (sb[2] + sb[5]) * 0.5,
    );
    let surface_seed = stump.extreme_vertex(0.0, 0.0, -1.0);
    let picked = merged.pick_component(surface_seed[0], surface_seed[1], surface_seed[2]);
    println!(
        "[2] pick_component(surface seed)= {} (expect {comp16})",
        picked
    );
    assert_eq!(picked as u32, comp16);

    // 就位道分析
    let est = estimate_axis(&stump);
    println!("[3] estimate_axis=[{:.3},{:.3},{:.3}]", est[0], est[1], est[2]);
    let axis = [0.0, 0.0, -1.0];
    let base = analyze_axis(&stump, axis[0], axis[1], axis[2]).expect("analyze_axis");
    println!(
        "[3] analyze_axis(-Z): ratio={:.4} undercutArea={:.2} totalArea={:.2} verts={} depths={}",
        base.ratio(),
        base.undercut_area(),
        base.total_area(),
        base.vertex_count(),
        base.native_depths().len()
    );
    assert_eq!(base.native_depths().len() as u32, stump.vertex_count());
    assert!(base.total_area() > 10.0);
    let opt = optimize_axis(&stump, axis[0], axis[1], axis[2], 12.0).expect("optimize_axis");
    println!(
        "[3] optimize_axis: [{:.4},{:.4},{:.4}] ratio={:.4} (base {:.4})",
        opt[0], opt[1], opt[2], opt[3], base.ratio()
    );
    assert!(opt[3] <= base.ratio() + 1e-6, "优化后倒凹不应增大");
    let opt_axis = DVec3::new(opt[0], opt[1], opt[2]);
    assert!((opt_axis.length() - 1.0).abs() < 1e-6);

    // 边缘线 + 生成牙冠
    let mut tracer = make_margin_tracer(&stump).expect("make_margin_tracer");
    let ax = tracer.set_axis(axis[0], axis[1], axis[2]).expect("set_axis");
    assert!((ax[0]).abs() < 1e-9 && (ax[2] + 1.0).abs() < 1e-9);
    let seed = stump.extreme_vertex(axis[0], axis[1], axis[2]);
    let margin = tracer
        .propose_margin(seed[0], seed[1], seed[2], axis[0], axis[1], axis[2])
        .expect("propose_margin");
    let mpts = margin.native_points().to_vec();
    println!(
        "[4] margin: points={} length={:.2}mm axis=[{:.2},{:.2},{:.2}]",
        margin.point_count(),
        margin.length_mm(),
        margin.axis()[0],
        margin.axis()[1],
        margin.axis()[2]
    );
    assert!(margin.point_count() >= 12);
    let design = tracer
        .design_crown(
            mpts.clone(),
            16,
            0.05,
            0.8,
            1.0,
            0.6,
            0.08,
        )
        .expect("design_crown");
    println!(
        "[4] design: crown tris={} verts={} inner tris={} closed={} minThick={:.3}",
        design.crown_triangle_count(),
        design.crown_vertex_count(),
        design.inner_triangle_count(),
        design.crown_closed(),
        design.min_thickness_mm()
    );
    assert!(design.crown_triangle_count() > 1000);
    assert!(design.crown_closed());

    // 冠检测（基于建模缓存）
    let th = tracer.thickness_map(0.6).expect("crown thickness_map");
    let thv = th.native_values();
    println!(
        "[5] crown thickness: count={}/{} min={:.3} max={:.3} mean={:.3} belowRatio={:.4} colors={}",
        th.count(),
        th.vertex_count(),
        th.min_value(),
        th.max_value(),
        th.mean_value(),
        th.below_ratio(),
        th.native_colors().len()
    );
    assert!(th.count() > 1000);
    assert!(th.mean_value() > 0.1);
    assert_eq!(th.native_colors().len(), th.vertex_count() as usize * 3);
    assert!((0.0..=1.0).contains(&th.below_ratio()));
    let _ = thv;

    let occ = tracer
        .occlusion_map(&lower, 0.0, 0.0, -1.0, 0.5)
        .expect("crown occlusion_map");
    let occv = occ.native_values();
    let mut min_gap = f64::INFINITY;
    let mut max_gap = f64::NEG_INFINITY;
    for &v in occv.iter() {
        if v > -90.0 && v < 90.0 {
            min_gap = min_gap.min(v as f64);
            max_gap = max_gap.max(v as f64);
        }
    }
    println!(
        "[5] crown occlusion: count={}/{} minGap={:.3} maxGap={:.3} mean={:.3} belowRatio={:.4}",
        occ.count(),
        occ.vertex_count(),
        min_gap,
        max_gap,
        occ.mean_value(),
        occ.below_ratio()
    );
    assert!(occ.count() > 100);
    assert!(min_gap < 5.0);

    let seg = tracer
        .native_slice_crown(center.x, center.y, 22.0, 0.0, 0.0, 1.0)
        .expect("slice_crown");
    println!("[5] slice_crown: segments={} floats={}", seg.len() / 6, seg.len());
    assert!(seg.len() >= 6 && seg.len() % 6 == 0);

    // 边缘线下沉
    let m0 = mean3(&mpts);
    let sunk = tracer.sink_margin(0.3).expect("sink_margin");
    let sp = sunk.native_points().to_vec();
    let m1 = mean3(&sp);
    println!(
        "[6] sink_margin(0.3): points={} length={:.2} dz_mean={:.3} (应≈+0.30)",
        sunk.point_count(),
        sunk.length_mm(),
        m1.z - m0.z
    );
    assert!(sp.len() >= mpts.len());
    let dz = m1.z - m0.z;
    assert!(dz > 0.15 && dz < 0.45, "下沉后边缘线应沿 -axis 移动约 0.3mm，实际 {dz:.3}");

    // 下沉后原牙冠缓存应失效；用新边缘线重新生成牙冠，再切换为自由网格编辑
    let rebuilt = tracer
        .design_crown(sp.clone(), 16, 0.05, 0.8, 1.0, 0.6, 0.08)
        .expect("re-design after sink");
    println!(
        "[6] re-design after sink: crownTris={} closed={} marginLen={:.2}",
        rebuilt.crown_triangle_count(),
        rebuilt.crown_closed(),
        sunk.length_mm()
    );
    let crown_mesh = tracer.crown_mesh().expect("crown_mesh");
    println!(
        "[7] crown_mesh: tris={} verts={}",
        crown_mesh.triangle_count(),
        crown_mesh.vertex_count()
    );
    let mut editor: CrownEditor = make_crown_editor(&crown_mesh).expect("make_crown_editor");
    let cb = crown_mesh.bounds();
    let ccenter = DVec3::new(
        (cb[0] + cb[3]) * 0.5,
        (cb[1] + cb[4]) * 0.5,
        (cb[2] + cb[5]) * 0.5,
    );
    let hit = crown_mesh.extreme_vertex(0.0, 0.0, -1.0); // 咬合面最高点（-Z 方向极值）
    let hitp = DVec3::new(hit[0], hit[1], hit[2]);
    println!(
        "[7] editor hit point=({:.2},{:.2},{:.2}) center=({:.2},{:.2},{:.2})",
        hitp.x, hitp.y, hitp.z, ccenter.x, ccenter.y, ccenter.z
    );
    let v0 = crown_mesh.vertex_count();
    for kind in ["add", "remove", "smooth", "flatten"] {
        let before = editor.result().bounds();
        let r = editor
            .prepare_brush(hitp.x, hitp.y, hitp.z, 2.5, 0.6, kind)
            .unwrap_or_else(|_| panic!("prepare_brush {kind} failed"));
        let after = r.bounds();
        let moved = (0..6).map(|i| (after[i] - before[i]).abs()).fold(0.0f64, f64::max);
        println!(
            "[8] brush {kind}: verts={} tris={} closed={} boundsDelta={:.4} undoSteps={}",
            r.vertex_count(),
            r.triangle_count(),
            r.closed(),
            moved,
            r.undo_steps()
        );
        assert_eq!(r.vertex_count(), v0, "笔刷不应改变顶点数");
        assert!(moved > 1e-5, "笔刷 {kind} 应产生真实位移");
    }
    // 撤销 4 次回到初始包围盒
    for _ in 0..4 {
        let _ = editor.undo().expect("undo brush");
    }
    let back = editor.result().bounds();
    let back_delta = (0..6).map(|i| (back[i] - cb[i]).abs()).fold(0.0f64, f64::max);
    println!("[8] undo x4 -> boundsDelta from original = {:.6}", back_delta);
    assert!(back_delta < 1e-6, "撤销后应恢复初始形态");

    // 变形：膨隆 / 收窄 / 拉伸
    for (kind, amount) in [("bulge", 0.2), ("taper", 0.15), ("stretch", 0.15)] {
        eprintln!("  trying deform {kind} amount={amount} ...");
        let before = editor.result().bounds();
        let r = editor
            .deform(kind, hitp.x, hitp.y, hitp.z, 0.0, 0.0, 1.0, 4.0, amount)
            .unwrap_or_else(|_| panic!("deform {kind} failed"));
        let after = r.bounds();
        let delta = (0..6).map(|i| (after[i] - before[i]).abs()).fold(0.0f64, f64::max);
        println!(
            "[9] deform {kind}({amount}): closed={} boundsDelta={:.4} undoSteps={}",
            r.closed(),
            delta,
            r.undo_steps()
        );
        if kind == "bulge" {
            assert!(delta > 1e-4, "膨隆应改变包围盒");
        }
        assert!(r.undo_steps() > 0, "变形 {kind} 应写入撤销记录");
        let _ = editor.undo().expect("undo deform");
    }
    let after_deform_undo = editor.result().bounds();
    let dd = (0..6)
        .map(|i| (after_deform_undo[i] - cb[i]).abs())
        .fold(0.0f64, f64::max);
    assert!(dd < 1e-6);

    // 检查工具（自由网格上的厚度 / 咬合 / 剖面 / 射线）
    let eth = editor.thickness_map(0.6).expect("editor thickness_map");
    println!(
        "[10] editor thickness: count={}/{} mean={:.3} belowRatio={:.4}",
        eth.count(),
        eth.vertex_count(),
        eth.mean_value(),
        eth.below_ratio()
    );
    assert_eq!(eth.vertex_count(), v0);
    assert!(eth.count() > 1000);
    let eocc = editor
        .occlusion_map(&lower, 0.0, 0.0, -1.0, 0.5)
        .expect("editor occlusion_map");
    println!(
        "[10] editor occlusion: count={}/{} mean={:.3} belowRatio={:.4}",
        eocc.count(),
        eocc.vertex_count(),
        eocc.mean_value(),
        eocc.below_ratio()
    );
    assert!(eocc.count() > 100);
    let eslice = editor
        .native_slice(ccenter.x, ccenter.y, ccenter.z, 0.0, 1.0, 0.0)
        .expect("editor slice");
    println!("[10] editor slice: segments={} floats={}", eslice.len() / 6, eslice.len());
    assert!(eslice.len() >= 6 && eslice.len() % 6 == 0);
    let ray = editor.raycast(ccenter.x, ccenter.y, cb[2] - 10.0, 0.0, 0.0, 1.0);
    println!("[10] editor raycast from occlusal side: t={:.3} (crown z min {:.3})", ray, cb[2]);
    assert!((ray - 10.0).abs() < 4.0, "沿 +Z 射线应击中牙冠咬合面附近");

    // 螺丝通道：从咬合面顶部中心沿 +Z 贯穿内外壁
    let before = editor.result();
    let ch = editor
        .screw_channel(ccenter.x, ccenter.y, cb[2] - 0.5, 0.0, 0.0, 1.0, 1.0)
        .unwrap_or_else(|_| panic!("screw_channel failed"));
    println!(
        "[11] screw_channel: tris {} -> {}, verts {} -> {}, closed={}, canUndo={}",
        before.triangle_count(),
        ch.triangle_count(),
        before.vertex_count(),
        ch.vertex_count(),
        ch.closed(),
        ch.can_undo()
    );
    assert!(ch.closed(), "螺丝通道切割后应保持水密");
    assert_ne!(ch.triangle_count(), before.triangle_count());
    let undone = editor.undo().expect("undo screw_channel");
    println!(
        "[11] undo screw_channel: tris back to {}, closed={}, sameAsOriginal={}",
        undone.triangle_count(),
        undone.closed(),
        undone.triangle_count() == before.triangle_count()
    );
    assert_eq!(undone.triangle_count(), before.triangle_count());
    // 重置回原始牙冠
    let reset = editor.reset();
    assert_eq!(reset.vertex_count(), v0);
    println!("[11] reset -> verts={} tris={}", reset.vertex_count(), reset.triangle_count());
    println!("TASK9 PROBE ALL PASS");
}
