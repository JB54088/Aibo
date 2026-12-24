//! 任务 9：牙列叠加 / FDI 自动划分、数据修整（模型编辑 / 就位道 / 边缘线下沉）、
//! 冠编辑检测（厚度 / 咬合 / 剖面）与齿科自由编辑（变形 / 螺丝通道）。
//!
//! 所有操作都是真实几何计算（顶点形变、BVH 射线、柱面切割与边界缝合等），不依赖前端伪造数据。

use std::collections::{HashMap, HashSet};

use dentcraft_mesh::{Bvh, TriMesh};
use glam::DVec3;
use js_sys::Float32Array;
use wasm_bindgen::prelude::*;

use super::{
    CrownEditor, EditMeshResult, ImportedMesh, MarginResult, MarginTracerHandle,
    SCULPT_HISTORY_LIMIT, build_vertex_adjacency, mesh_to_buffers,
};

/// 编辑历史记录：顶点改动用坐标快照，拓扑改动用整网格快照。
pub(crate) enum CrownUndo {
    Verts(Vec<(u32, DVec3)>),
    Mesh(TriMesh, usize),
}

// ===========================================================================
// 一、多文件叠加 + 牙列 FDI 自动划分
// ===========================================================================

/// 合并两个导入网格（多文件叠加：坐标保持不变，直接合并三角网格）。
#[wasm_bindgen]
pub fn merge_mesh(a: &ImportedMesh, b: &ImportedMesh) -> ImportedMesh {
    let mut mesh = a.mesh.clone();
    mesh.merge(&b.mesh);
    ImportedMesh { mesh }
}

/// 复制一份网格句柄（叠加导入时保留每个源文件分片用于对颌检测）。
#[wasm_bindgen]
pub fn clone_mesh(mesh: &ImportedMesh) -> ImportedMesh {
    ImportedMesh {
        mesh: mesh.mesh.clone(),
    }
}

/// 把合并网格拆成各连通分片（保留原始坐标，顺序与分片编号一致）。
pub(crate) fn split_components(mesh: &TriMesh) -> (Vec<u32>, Vec<TriMesh>) {
    let n = mesh.positions.len();
    let mut parent: Vec<u32> = (0..n as u32).collect();
    fn find(parent: &mut [u32], mut x: u32) -> u32 {
        while parent[x as usize] != x {
            parent[x as usize] = parent[parent[x as usize] as usize];
            x = parent[x as usize];
        }
        x
    }
    for t in &mesh.triangles {
        for &v in &t[1..] {
            let a = find(&mut parent, t[0]);
            let b = find(&mut parent, v);
            if a != b {
                parent[b as usize] = a;
            }
        }
    }
    let mut root_label = vec![u32::MAX; n];
    let mut count = 0usize;
    for t in &mesh.triangles {
        for &v in t {
            let r = find(&mut parent, v) as usize;
            if root_label[r] == u32::MAX {
                root_label[r] = count as u32;
                count += 1;
            }
        }
    }
    let labels: Vec<u32> = (0..n)
        .map(|i| {
            let r = find(&mut parent, i as u32) as usize;
            root_label[r]
        })
        .collect();
    let mut subs: Vec<TriMesh> = (0..count)
        .map(|_| TriMesh {
            positions: Vec::new(),
            triangles: Vec::new(),
        })
        .collect();
    let mut remap = vec![u32::MAX; n];
    for t in &mesh.triangles {
        let c = labels[t[0] as usize] as usize;
        let mut nt = [0u32; 3];
        for k in 0..3 {
            let v = t[k] as usize;
            if remap[v] == u32::MAX {
                remap[v] = subs[c].positions.len() as u32;
                subs[c].positions.push(mesh.positions[v]);
            }
            nt[k] = remap[v];
        }
        subs[c].triangles.push(nt);
    }
    (labels, subs)
}

/// 拾取点所在连通分片的编号（最近三角面的分片）；失败返回 -1。
pub(crate) fn pick_component(mesh: &TriMesh, point: DVec3) -> i32 {
    if mesh.is_empty() || !point.is_finite() {
        return -1;
    }
    let bvh = Bvh::build(mesh);
    let Some(hit) = bvh.closest_point(mesh, point) else {
        return -1;
    };
    let (labels, _) = split_components(mesh);
    let first = mesh.triangles[hit.triangle as usize][0] as usize;
    labels[first] as i32
}

/// 提取指定编号的连通分片（原始坐标）。
pub(crate) fn extract_component(mesh: &TriMesh, component: u32) -> Result<TriMesh, JsValue> {
    let (_, subs) = split_components(mesh);
    subs.into_iter()
        .nth(component as usize)
        .filter(|m| !m.is_empty())
        .ok_or_else(|| JsValue::from_str("指定的牙位分片不存在，请重新分析牙列"))
}

fn r4(v: f64) -> String {
    format!("{v:.4}")
}

fn json_vec3(p: DVec3) -> String {
    format!("[{},{},{}]", r4(p.x), r4(p.y), r4(p.z))
}

fn json_vec6(b: [f64; 6]) -> String {
    format!(
        "[{},{},{},{},{},{}]",
        r4(b[0]),
        r4(b[1]),
        r4(b[2]),
        r4(b[3]),
        r4(b[4]),
        r4(b[5])
    )
}

fn bounds_array(mesh: &TriMesh) -> Option<[f64; 6]> {
    mesh.bounds()
        .map(|b| [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z])
}

/// 预备体平坦咬合平台检测：咬合侧极值 0.3 mm 带内、法线几乎平行于咬合方向（夹角 ≤ ~8°）
/// 的三角面总面积（mm²）。天然牙冠咬合面由牙尖斜面 / 沟窝构成，极值处几乎没有大块平面；
/// 预备体咬合面被磨平，会形成明显的平坦平台。返回 (平台面积, 平台面积 / 包围盒水平投影面积)。
fn prep_plateau(mesh: &TriMesh, occl_dir: f64, bbox_xy: f64) -> (f64, f64) {
    let Some(b) = mesh.bounds() else {
        return (0.0, 0.0);
    };
    let extreme = if occl_dir > 0.0 { b.max.z } else { b.min.z };
    let band = 0.3;
    let mut plateau = 0.0;
    for tri in &mesh.triangles {
        let a = mesh.positions[tri[0] as usize];
        let bb = mesh.positions[tri[1] as usize];
        let c = mesh.positions[tri[2] as usize];
        let cross = (bb - a).cross(c - a);
        let len = cross.length();
        if len <= 1e-12 {
            continue;
        }
        let nz = (cross.z / len) * occl_dir;
        if nz < 0.99 {
            continue;
        }
        let z0 = a.z.min(bb.z).min(c.z);
        let z1 = a.z.max(bb.z).max(c.z);
        let near = if occl_dir > 0.0 {
            z0 >= extreme - band && z1 <= extreme + 1e-6
        } else {
            z1 <= extreme + band && z0 >= extreme - 1e-6
        };
        if near {
            plateau += 0.5 * len;
        }
    }
    let ratio = if bbox_xy > 1e-9 {
        plateau / bbox_xy
    } else {
        0.0
    };
    (plateau, ratio)
}

/// 拟合牙弓抛物线 `y = a x² + b x + c`（牙齿中心投影到 XY 平面）。
fn fit_arch_parabola(points: &[(f64, f64)]) -> Option<(f64, f64, f64)> {
    if points.len() < 4 {
        return None;
    }
    let mut s = [[0.0f64; 3]; 3];
    let mut r = [0.0f64; 3];
    for &(x, y) in points {
        let basis = [x * x, x, 1.0];
        for i in 0..3 {
            r[i] += basis[i] * y;
            for j in 0..3 {
                s[i][j] += basis[i] * basis[j];
            }
        }
    }
    let mut m = [[0.0f64; 4]; 3];
    for i in 0..3 {
        for j in 0..3 {
            m[i][j] = s[i][j];
        }
        m[i][3] = r[i];
    }
    for col in 0..3 {
        let mut piv = col;
        for row in col + 1..3 {
            if m[row][col].abs() > m[piv][col].abs() {
                piv = row;
            }
        }
        if m[piv][col].abs() < 1e-10 {
            return None;
        }
        m.swap(col, piv);
        let d = m[col][col];
        for j in col..4 {
            m[col][j] /= d;
        }
        for row in 0..3 {
            if row == col {
                continue;
            }
            let f = m[row][col];
            for j in col..4 {
                m[row][j] -= f * m[col][j];
            }
        }
    }
    Some((m[0][3], m[1][3], m[2][3]))
}

/// 牙列分析结果（JSON 字符串）：按 FDI 编号划分每颗牙所在分片。
///
/// 算法：
/// 1. 连通分片，把包围盒最大边 ≤ 20 mm 且三角面足够的分片视为牙齿；
/// 2. 按 Z 轴把牙齿分组（双颌模型按质心 Z 的最大间隙分成上颌 / 下颌；单颌归上颌）；
/// 3. 每组合对质心拟合抛物线牙弓，取顶点 x0 为中线；
/// 4. 以牙弓质心为极点、抛物线开口反方向为“前方”，按极角绝对值由小到大排序，
///    中线左侧（x < x0）为患者右侧（上 1x / 下 4x），右侧为患者左侧（上 2x / 下 3x）；
/// 5. 按牙弓咬合方向检测平坦咬合平台（平台面积 ≥ 4 mm² 且 ≥ 包围盒投影的 5%），标记为预备体 isPrep。
pub(crate) fn analyze_dentition_json(mesh: &TriMesh, single_lower: bool) -> String {
    let (_, subs) = split_components(mesh);
    let component_count = subs.len();
    struct Tooth {
        component: usize,
        centroid: DVec3,
        top: DVec3,
        bounds: [f64; 6],
        triangles: u32,
        prep_score: f64,
        is_prep: bool,
        fdi: u32,
    }
    let mut teeth: Vec<Tooth> = Vec::new();
    for (ci, sub) in subs.iter().enumerate() {
        if sub.is_empty() {
            continue;
        }
        let Some(b) = bounds_array(sub) else {
            continue;
        };
        let dx = b[3] - b[0];
        let dy = b[4] - b[1];
        let dz = b[5] - b[2];
        let max_dim = dx.max(dy).max(dz);
        if max_dim > 20.0 || sub.triangle_count() < 200 || max_dim < 2.0 {
            continue; // 牙龈 / 牙龈底座等大面积分片
        }
        let centroid =
            sub.positions.iter().copied().sum::<DVec3>() / sub.positions.len().max(1) as f64;
        let top = sub
            .positions
            .iter()
            .copied()
            .max_by(|a, b| a.z.partial_cmp(&b.z).unwrap_or(std::cmp::Ordering::Equal))
            .unwrap_or(centroid);
        teeth.push(Tooth {
            component: ci,
            centroid,
            top,
            bounds: b,
            triangles: sub.triangle_count() as u32,
            prep_score: 0.0,
            is_prep: false,
            fdi: 0,
        });
    }

    // 双颌：按分片包围盒 Z 中点排序（不受网格顶点疏密影响），最大间隙 > 3 mm 且两侧各 ≥ 4 颗牙处
    // 切分为下颌（低）/ 上颌（高）。用 Z 中点而非质心：牙冠顶点多集中在咬合面，质心会偏向咬合侧。
    let mut zs: Vec<(f64, usize)> = teeth
        .iter()
        .enumerate()
        .map(|(i, t)| ((t.bounds[2] + t.bounds[5]) * 0.5, i))
        .collect();
    zs.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut split_at: Option<usize> = None;
    if teeth.len() >= 8 {
        let mut best_gap = 0.0f64;
        for k in 1..zs.len() {
            if k < 4 || zs.len() - k < 4 {
                continue;
            }
            let gap = zs[k].0 - zs[k - 1].0;
            if gap > best_gap {
                best_gap = gap;
                split_at = Some(k);
            }
        }
        if best_gap < 3.0 {
            split_at = None;
        }
    }
    let mut lower_indices: Vec<usize> = Vec::new();
    let mut upper_indices: Vec<usize> = Vec::new();
    match split_at {
        Some(k) => {
            for &(_, idx) in &zs[..k] {
                lower_indices.push(idx);
            }
            for &(_, idx) in &zs[k..] {
                upper_indices.push(idx);
            }
        }
        None => {
            let arch = if single_lower {
                &mut lower_indices
            } else {
                &mut upper_indices
            };
            arch.extend(0..teeth.len());
        }
    }

    let mut arches: Vec<(bool, usize, f64)> = Vec::new(); // (is_upper, count, midline_x0)
    for (is_upper, indices) in [(true, upper_indices), (false, lower_indices)] {
        if indices.is_empty() {
            continue;
        }
        let pts: Vec<(f64, f64)> = indices
            .iter()
            .map(|&i| (teeth[i].centroid.x, teeth[i].centroid.y))
            .collect();
        let fit = fit_arch_parabola(&pts);
        let mean_x = pts.iter().map(|p| p.0).sum::<f64>() / pts.len() as f64;
        let (a, b, _c) = fit.unwrap_or((0.0, 0.0, 0.0));
        let x0 = if fit.is_some() && a.abs() > 1e-9 {
            -b / (2.0 * a)
        } else {
            mean_x
        };
        // 前方：抛物线开口的反方向（A < 0 开口向下 → 前方 +Y；A > 0 → 前方 -Y）。
        let front_sign = if fit.is_some() && a.abs() > 1e-9 {
            if a < 0.0 { 1.0 } else { -1.0 }
        } else {
            1.0
        };
        let center_x = pts.iter().map(|p| p.0).sum::<f64>() / pts.len() as f64;
        let center_y = pts.iter().map(|p| p.1).sum::<f64>() / pts.len() as f64;
        let mut right: Vec<(f64, usize)> = Vec::new();
        let mut left: Vec<(f64, usize)> = Vec::new();
        for &idx in &indices {
            let c = teeth[idx].centroid;
            let dx = c.x - center_x;
            let df = (c.y - center_y) * front_sign;
            let theta = dx.atan2(df).abs();
            if c.x < x0 {
                right.push((theta, idx));
            } else {
                left.push((theta, idx));
            }
        }
        right.sort_by(|p, q| p.0.partial_cmp(&q.0).unwrap_or(std::cmp::Ordering::Equal));
        left.sort_by(|p, q| p.0.partial_cmp(&q.0).unwrap_or(std::cmp::Ordering::Equal));
        let (base_right, base_left) = if is_upper {
            (10u32, 20u32)
        } else {
            (40u32, 30u32)
        };
        for (k, &(_, idx)) in right.iter().enumerate() {
            teeth[idx].fdi = base_right + (k as u32 + 1).min(8);
        }
        for (k, &(_, idx)) in left.iter().enumerate() {
            teeth[idx].fdi = base_left + (k as u32 + 1).min(8);
        }
        // 预备体检测：按该颌咬合方向（上颌朝下 −Z，下颌朝上 +Z）检测平坦咬合平台
        let occl_dir = if is_upper { -1.0 } else { 1.0 };
        for &idx in &indices {
            let t = &mut teeth[idx];
            let bbox_xy = ((t.bounds[3] - t.bounds[0]) * (t.bounds[4] - t.bounds[1])).max(1e-9);
            let (area, ratio) = prep_plateau(&subs[t.component], occl_dir, bbox_xy);
            t.prep_score = ratio;
            // Narrow incisors may have a small absolute table. Require a stronger
            // relative signal for these, without relaxing the posterior filter.
            let narrow = t.fdi % 10 <= 2 && bbox_xy < 55.0;
            t.is_prep = (area >= 4.0 && ratio >= 0.05) || (narrow && area >= 3.0 && ratio >= 0.07);
        }
        arches.push((is_upper, indices.len(), x0));
    }

    teeth.sort_by_key(|t| t.fdi);
    let mut teeth_json = String::new();
    for (i, t) in teeth.iter().enumerate() {
        if i > 0 {
            teeth_json.push(',');
        }
        teeth_json.push_str(&format!(
            "{{\"fdi\":{},\"component\":{},\"isPrep\":{},\"prepScore\":{},\"triangles\":{},\"centroid\":{},\"top\":{},\"bounds\":{}}}",
            t.fdi,
            t.component,
            t.is_prep,
            r4(t.prep_score),
            t.triangles,
            json_vec3(t.centroid),
            json_vec3(t.top),
            json_vec6(t.bounds),
        ));
    }
    let mut arches_json = String::new();
    for (i, (is_upper, count, x0)) in arches.iter().enumerate() {
        if i > 0 {
            arches_json.push(',');
        }
        arches_json.push_str(&format!(
            "{{\"upper\":{},\"teeth\":{},\"midlineX\":{}}}",
            is_upper,
            count,
            r4(*x0)
        ));
    }
    format!(
        "{{\"components\":{},\"teeth\":[{}],\"arches\":[{}]}}",
        component_count, teeth_json, arches_json
    )
}

// ===========================================================================
// 二、数据修整：就位道分析（倒凹分布 + 自动优化）
// ===========================================================================

/// 就位道分析结果：逐顶点倒凹深度（沿就位方向被上方牙体遮挡的距离，mm）+ 面积统计。
#[wasm_bindgen]
pub struct AxisUndercutResult {
    depths: Vec<f32>,
    undercut_area: f64,
    total_area: f64,
    ratio: f64,
    axis: [f64; 3],
    vertex_count: u32,
}

#[wasm_bindgen]
impl AxisUndercutResult {
    /// 逐顶点倒凹深度（与模型顶点一一对应；0 表示无倒凹）。
    pub fn depths(&self) -> Float32Array {
        Float32Array::from(self.depths.as_slice())
    }

    /// 实际使用的就位方向（单位向量）。
    pub fn axis(&self) -> Vec<f64> {
        self.axis.to_vec()
    }

    #[wasm_bindgen(getter)]
    pub fn undercut_area(&self) -> f64 {
        self.undercut_area
    }

    #[wasm_bindgen(getter)]
    pub fn total_area(&self) -> f64 {
        self.total_area
    }

    /// 倒凹面积占比（0–1）。
    #[wasm_bindgen(getter)]
    pub fn ratio(&self) -> f64 {
        self.ratio
    }

    #[wasm_bindgen(getter)]
    pub fn vertex_count(&self) -> u32 {
        self.vertex_count
    }
}

fn undercut_depths(mesh: &TriMesh, bvh: &Bvh, axis: DVec3) -> Vec<f32> {
    let eps = 0.004;
    let mut out = vec![0.0f32; mesh.positions.len()];
    for (i, p) in mesh.positions.iter().copied().enumerate() {
        if let Some(hit) = bvh.raycast(mesh, p + axis * eps, axis) {
            let t = hit.t - eps;
            if t > 0.02 {
                out[i] = t as f32;
            }
        }
    }
    out
}

fn axis_stats(mesh: &TriMesh, depths: &[f32]) -> (f64, f64) {
    let mut undercut = 0.0;
    let mut total = 0.0;
    for tri in &mesh.triangles {
        let a = mesh.positions[tri[0] as usize];
        let b = mesh.positions[tri[1] as usize];
        let c = mesh.positions[tri[2] as usize];
        let area = 0.5 * (b - a).cross(c - a).length();
        if area <= 1e-12 {
            continue;
        }
        total += area;
        let d = (depths[tri[0] as usize] as f64
            + depths[tri[1] as usize] as f64
            + depths[tri[2] as usize] as f64)
            / 3.0;
        if d > 0.05 {
            undercut += area;
        }
    }
    (undercut, total)
}

/// 计算给定就位方向下的逐顶点倒凹深度与倒凹面积占比。
#[wasm_bindgen]
pub fn analyze_axis(
    mesh: &ImportedMesh,
    ax: f64,
    ay: f64,
    az: f64,
) -> Result<AxisUndercutResult, JsValue> {
    let axis = DVec3::new(ax, ay, az);
    if !axis.is_finite() || axis.length_squared() < 1e-18 {
        return Err(JsValue::from_str("就位方向无效"));
    }
    if mesh.mesh.is_empty() {
        return Err(JsValue::from_str("模型为空，无法分析就位道"));
    }
    let axis = axis.normalize();
    let bvh = Bvh::build(&mesh.mesh);
    let depths = undercut_depths(&mesh.mesh, &bvh, axis);
    let (undercut_area, total_area) = axis_stats(&mesh.mesh, &depths);
    let ratio = if total_area > 1e-12 {
        undercut_area / total_area
    } else {
        0.0
    };
    Ok(AxisUndercutResult {
        depths,
        undercut_area,
        total_area,
        ratio,
        axis: [axis.x, axis.y, axis.z],
        vertex_count: mesh.mesh.positions.len() as u32,
    })
}

fn orthonormal_basis(d: DVec3) -> (DVec3, DVec3) {
    let helper = if d.z.abs() < 0.9 { DVec3::Z } else { DVec3::X };
    let e1 = d.cross(helper).normalize_or_zero();
    let e2 = d.cross(e1).normalize_or_zero();
    (e1, e2)
}

/// 自动优化就位道：在当前方向周围 `max_tilt_deg` 圆锥内搜索倒凹面积最小的方向。
///
/// 返回 `[x, y, z, ratio]`（单位方向 + 该方向的倒凹占比）。采样顶点 + 真实 BVH 射线评估。
#[wasm_bindgen]
pub fn optimize_axis(
    mesh: &ImportedMesh,
    ax: f64,
    ay: f64,
    az: f64,
    max_tilt_deg: f64,
) -> Result<Vec<f64>, JsValue> {
    let axis = DVec3::new(ax, ay, az);
    if !axis.is_finite() || axis.length_squared() < 1e-18 {
        return Err(JsValue::from_str("就位方向无效"));
    }
    if mesh.mesh.is_empty() {
        return Err(JsValue::from_str("模型为空，无法分析就位道"));
    }
    let axis = axis.normalize();
    let max_tilt = max_tilt_deg.clamp(0.0, 45.0);
    let bvh = Bvh::build(&mesh.mesh);
    let n = mesh.mesh.positions.len();
    let stride = (n / 320).max(1);
    let samples: Vec<DVec3> = mesh
        .mesh
        .positions
        .iter()
        .copied()
        .step_by(stride)
        .collect();
    let eval = |dir: DVec3| -> f64 {
        let eps = 0.004;
        let mut hit_count = 0usize;
        for &p in &samples {
            if let Some(hit) = bvh.raycast(&mesh.mesh, p + dir * eps, dir) {
                if hit.t - eps > 0.05 {
                    hit_count += 1;
                }
            }
        }
        hit_count as f64 / samples.len().max(1) as f64
    };
    let tilt_dir = |tilt_deg: f64, azim: f64| -> DVec3 {
        let (e1, e2) = orthonormal_basis(axis);
        let t = tilt_deg.to_radians();
        (axis * t.cos() + (e1 * azim.cos() + e2 * azim.sin()) * t.sin()).normalize()
    };
    let mut best_dir = axis;
    let mut best_score = eval(axis);
    let mut best_tilt = 0.0f64;
    let mut best_azim = 0.0f64;
    if max_tilt > 0.0 {
        let tilt_steps = [
            3.0, 6.0, 9.0, 12.0, 15.0, 18.0, 21.0, 24.0, 30.0, 36.0, 45.0,
        ];
        let azimuths = 12;
        for &tilt in &tilt_steps {
            if tilt > max_tilt + 1e-9 {
                continue;
            }
            for k in 0..azimuths {
                let az = std::f64::consts::TAU * k as f64 / azimuths as f64;
                let dir = tilt_dir(tilt, az);
                let score = eval(dir) + tilt * 1e-4;
                if score < best_score - 1e-9 {
                    best_score = score;
                    best_dir = dir;
                    best_tilt = tilt;
                    best_azim = az;
                }
            }
        }
        // 局部细化：围绕最优倾角 / 方位做两轮搜索。
        for _round in 0..2 {
            let mut improved = false;
            for &dt in &[-1.5f64, 1.5] {
                let try_tilt = (best_tilt + dt).clamp(0.0, max_tilt);
                if try_tilt == 0.0 {
                    let dir = axis;
                    let score = eval(dir);
                    if score < best_score - 1e-9 {
                        best_score = score;
                        best_dir = dir;
                        best_tilt = 0.0;
                        best_azim = 0.0;
                        improved = true;
                    }
                    continue;
                }
                for &da in &[-0.35f64, 0.35] {
                    let az = best_azim + da;
                    let dir = tilt_dir(try_tilt, az);
                    let score = eval(dir) + try_tilt * 1e-4;
                    if score < best_score - 1e-9 {
                        best_score = score;
                        best_dir = dir;
                        best_tilt = try_tilt;
                        best_azim = az;
                        improved = true;
                    }
                }
            }
            if !improved {
                break;
            }
        }
    }
    let depths = undercut_depths(&mesh.mesh, &bvh, best_dir);
    let (undercut_area, total_area) = axis_stats(&mesh.mesh, &depths);
    let ratio = if total_area > 1e-12 {
        undercut_area / total_area
    } else {
        0.0
    };
    Ok(vec![best_dir.x, best_dir.y, best_dir.z, ratio])
}

// ===========================================================================
// 三、冠编辑检测工具：厚度 / 咬合 / 剖面
// ===========================================================================

/// 检测热力图结果：逐顶点颜色（RGB float32）+ 数值 + 统计。
#[wasm_bindgen]
pub struct HeatmapResult {
    colors: Vec<f32>,
    values: Vec<f32>,
    min: f64,
    max: f64,
    mean: f64,
    below_ratio: f64,
    count: u32,
    threshold: f64,
    mode: String,
}

#[cfg(not(target_arch = "wasm32"))]
impl HeatmapResult {
    /// 原生测试 / 探针读取（WASM 下用 `colors()` / `values()`）。
    pub fn native_colors(&self) -> &[f32] {
        &self.colors
    }
    pub fn native_values(&self) -> &[f32] {
        &self.values
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl AxisUndercutResult {
    /// 原生测试 / 探针读取逐顶点倒凹深度（WASM 下用 `depths()`）。
    pub fn native_depths(&self) -> &[f32] {
        &self.depths
    }
}

#[wasm_bindgen]
impl HeatmapResult {
    /// 逐顶点 RGB 颜色（长度 = 顶点数 × 3，供 Three.js 顶点色渲染）。
    pub fn colors(&self) -> Float32Array {
        Float32Array::from(self.colors.as_slice())
    }

    /// 逐顶点检测值（mm）。厚度无效值为 -1，咬合未测量点为 NaN，以免与负间距混淆。
    pub fn values(&self) -> Float32Array {
        Float32Array::from(self.values.as_slice())
    }

    #[wasm_bindgen(getter)]
    pub fn min_value(&self) -> f64 {
        self.min
    }

    #[wasm_bindgen(getter)]
    pub fn max_value(&self) -> f64 {
        self.max
    }

    #[wasm_bindgen(getter)]
    pub fn mean_value(&self) -> f64 {
        self.mean
    }

    /// 面积加权的低于阈值占比（厚度：< 阈值；咬合：接触 / 穿透占比）。
    #[wasm_bindgen(getter)]
    pub fn below_ratio(&self) -> f64 {
        self.below_ratio
    }

    #[wasm_bindgen(getter)]
    pub fn count(&self) -> u32 {
        self.count
    }

    #[wasm_bindgen(getter)]
    pub fn threshold(&self) -> f64 {
        self.threshold
    }

    /// 检测类型（`thickness` / `occlusion`）。
    #[wasm_bindgen(getter)]
    pub fn mode(&self) -> String {
        self.mode.clone()
    }

    /// 顶点总数（= colors 长度 / 3）。
    #[wasm_bindgen(getter)]
    pub fn vertex_count(&self) -> u32 {
        (self.colors.len() / 3) as u32
    }
}

fn lerp3(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

const NEUTRAL_COLOR: [f32; 3] = [0.52, 0.55, 0.60];

/// 厚度色标：< 阈值 红→橙（过薄预警）；≥ 阈值 绿→蓝。
fn thickness_color(t: f64, threshold: f64) -> [f32; 3] {
    if !t.is_finite() || t <= 0.0 {
        return NEUTRAL_COLOR;
    }
    let th = threshold.max(1e-3);
    if t < th {
        let u = (t / th).clamp(0.0, 1.0) as f32;
        lerp3([0.96, 0.10, 0.08], [1.0, 0.80, 0.15], u)
    } else {
        let u = ((t - th) / (th * 1.8)).clamp(0.0, 1.0) as f32;
        lerp3([0.24, 0.82, 0.36], [0.15, 0.42, 0.88], u)
    }
}

/// 咬合色标：穿透红 → 接触区（0–阈值）橙 / 黄 → 近接触区绿 → 无接触蓝。
fn occlusion_color(c: f64, threshold: f64) -> [f32; 3] {
    if !c.is_finite() || c > 50.0 {
        return [0.22, 0.42, 0.85];
    }
    if c < 0.0 {
        return [0.92, 0.08, 0.08];
    }
    let th = threshold.max(0.01);
    if c <= th {
        let u = (c / th).clamp(0.0, 1.0) as f32;
        lerp3([0.98, 0.22, 0.10], [1.0, 0.78, 0.16], u)
    } else if c <= th + 1.5 {
        let u = ((c - th) / 1.5).clamp(0.0, 1.0) as f32;
        lerp3([0.95, 0.90, 0.25], [0.22, 0.78, 0.38], u)
    } else {
        let u = ((c - th - 1.5) / 2.0).clamp(0.0, 1.0) as f32;
        lerp3([0.22, 0.78, 0.38], [0.20, 0.45, 0.85], u)
    }
}

struct HeatStats {
    min: f64,
    max: f64,
    mean: f64,
    below_area: f64,
    total_area: f64,
    count: u32,
}

fn finish_heatmap(
    values: Vec<f32>,
    colors: Vec<f32>,
    threshold: f64,
    mode: &str,
    stats: HeatStats,
) -> HeatmapResult {
    let below_ratio = if stats.total_area > 1e-12 {
        stats.below_area / stats.total_area
    } else {
        0.0
    };
    HeatmapResult {
        colors,
        values,
        min: stats.min,
        max: stats.max,
        mean: stats.mean,
        below_ratio,
        count: stats.count,
        threshold,
        mode: mode.to_string(),
    }
}

/// 网格壁厚热力图：从每个顶点沿内法线反方向发射射线，命中背面距离 = 壁厚。
fn shell_thickness(
    mesh: &TriMesh,
    offset: usize,
    thickness: &[f64],
    threshold: f64,
) -> Result<HeatmapResult, JsValue> {
    let n = mesh.positions.len();
    let mut values = vec![-1.0f32; n];
    let mut colors = vec![0.0f32; n * 3];
    for i in 0..n {
        colors[i * 3] = NEUTRAL_COLOR[0];
        colors[i * 3 + 1] = NEUTRAL_COLOR[1];
        colors[i * 3 + 2] = NEUTRAL_COLOR[2];
    }
    let (mut min_v, mut max_v, mut sum_v, mut count) = (f64::INFINITY, 0.0f64, 0.0f64, 0u32);
    for j in 0..thickness.len() {
        let gi = offset + j;
        if gi >= n {
            break;
        }
        let t = thickness[j];
        values[gi] = t as f32;
        min_v = min_v.min(t);
        max_v = max_v.max(t);
        sum_v += t;
        count += 1;
        let c = thickness_color(t, threshold);
        colors[gi * 3] = c[0];
        colors[gi * 3 + 1] = c[1];
        colors[gi * 3 + 2] = c[2];
    }
    let mut below_area = 0.0;
    let mut total_area = 0.0;
    for tri in &mesh.triangles {
        if tri.iter().any(|&v| (v as usize) < offset) {
            continue;
        }
        let a = mesh.positions[tri[0] as usize];
        let b = mesh.positions[tri[1] as usize];
        let c = mesh.positions[tri[2] as usize];
        let area = 0.5 * (b - a).cross(c - a).length();
        if area <= 1e-12 {
            continue;
        }
        total_area += area;
        let mean = tri.iter().map(|&v| values[v as usize] as f64).sum::<f64>() / 3.0;
        if mean < threshold {
            below_area += area;
        }
    }
    if count == 0 {
        min_v = 0.0;
    }
    let stats = HeatStats {
        min: min_v,
        max: max_v,
        mean: if count > 0 { sum_v / count as f64 } else { 0.0 },
        below_area,
        total_area,
        count,
    };
    Ok(finish_heatmap(
        values,
        colors,
        threshold,
        "thickness",
        stats,
    ))
}

fn thickness_heatmap(mesh: &TriMesh, threshold: f64) -> Result<HeatmapResult, JsValue> {
    if mesh.is_empty() {
        return Err(JsValue::from_str("模型为空，无法检测厚度"));
    }
    let bvh = Bvh::build(mesh);
    let normals = mesh.vertex_normals();
    let n = mesh.positions.len();
    let mut values = vec![-1.0f32; n];
    let mut colors = vec![0.0f32; n * 3];
    let mut valid = vec![false; n];
    let (mut min_v, mut max_v, mut sum_v, mut count) = (f64::INFINITY, 0.0f64, 0.0f64, 0u32);
    for i in 0..n {
        let p = mesh.positions[i];
        let nrm = normals[i].normalize_or_zero();
        let mut t = -1.0f64;
        if nrm.length_squared() > 0.5 {
            let eps = 2e-3;
            if let Some(hit) = bvh.raycast(mesh, p - nrm * eps, -nrm) {
                let d = hit.t + eps;
                if d > 1e-4 {
                    t = d;
                }
            }
        }
        if t > 0.0 {
            values[i] = t as f32;
            valid[i] = true;
            min_v = min_v.min(t);
            max_v = max_v.max(t);
            sum_v += t;
            count += 1;
            let c = thickness_color(t, threshold);
            colors[i * 3] = c[0];
            colors[i * 3 + 1] = c[1];
            colors[i * 3 + 2] = c[2];
        } else {
            colors[i * 3] = NEUTRAL_COLOR[0];
            colors[i * 3 + 1] = NEUTRAL_COLOR[1];
            colors[i * 3 + 2] = NEUTRAL_COLOR[2];
        }
    }
    let mut below_area = 0.0;
    let mut total_area = 0.0;
    for tri in &mesh.triangles {
        if !tri.iter().all(|&v| valid[v as usize]) {
            continue;
        }
        let a = mesh.positions[tri[0] as usize];
        let b = mesh.positions[tri[1] as usize];
        let c = mesh.positions[tri[2] as usize];
        let area = 0.5 * (b - a).cross(c - a).length();
        if area <= 1e-12 {
            continue;
        }
        total_area += area;
        let mean = tri.iter().map(|&v| values[v as usize] as f64).sum::<f64>() / 3.0;
        if mean < threshold {
            below_area += area;
        }
    }
    if count == 0 {
        min_v = 0.0;
    }
    let stats = HeatStats {
        min: min_v,
        max: max_v,
        mean: if count > 0 { sum_v / count as f64 } else { 0.0 },
        below_area,
        total_area,
        count,
    };
    Ok(finish_heatmap(
        values,
        colors,
        threshold,
        "thickness",
        stats,
    ))
}

/// 咬合热力图：沿 `dir` 向对颌投射，返回逐顶点间隙 + 颜色 + 接触 / 穿透统计。
///
/// `indices` 为参与检测的顶点（牙冠外表面），`outer_offset` 之前的内表面顶点保持中性色。
fn occlusion_heatmap(
    mesh: &TriMesh,
    opposing: &TriMesh,
    dir: DVec3,
    threshold: f64,
    indices: &[usize],
    outer_offset: usize,
) -> Result<HeatmapResult, JsValue> {
    if mesh.is_empty() {
        return Err(JsValue::from_str("牙冠网格为空，无法检测咬合"));
    }
    if opposing.is_empty() {
        return Err(JsValue::from_str(
            "未找到对颌模型：请通过「叠加导入」加入对颌（同一坐标系）后重试",
        ));
    }
    let bvh = Bvh::build(opposing);
    let n = mesh.positions.len();
    let mut values = vec![f32::NAN; n];
    let mut colors = vec![0.0f32; n * 3];
    for i in 0..n {
        colors[i * 3] = NEUTRAL_COLOR[0];
        colors[i * 3 + 1] = NEUTRAL_COLOR[1];
        colors[i * 3 + 2] = NEUTRAL_COLOR[2];
    }
    let mut valid = vec![false; n];
    let (mut min_c, mut max_c, mut sum_c, mut count) =
        (f64::INFINITY, f64::NEG_INFINITY, 0.0f64, 0u32);
    // Match the simulator's occlusal envelope, including points beyond the
    // opposing surface. Start outside the entire scan, not at the crown vertex.
    let origin_plane = opposing
        .positions
        .iter()
        .map(|p| p.dot(dir))
        .fold(f64::INFINITY, f64::min)
        - 1.0;
    for &vi in indices {
        let p = mesh.positions[vi];
        let back = p.dot(dir) - origin_plane;
        let Some(hit) = bvh.raycast(opposing, p - dir * back, dir) else {
            // Missing coverage is excluded from both the count and area.
            continue;
        };
        let value = hit.t - back;
        values[vi] = value as f32;
        valid[vi] = true;
        min_c = min_c.min(value);
        max_c = max_c.max(value);
        sum_c += value;
        count += 1;
        let col = occlusion_color(value, threshold);
        colors[vi * 3] = col[0];
        colors[vi * 3 + 1] = col[1];
        colors[vi * 3 + 2] = col[2];
    }
    // 面积加权统计（只统计外表面三角面）
    let mut contact_area = 0.0;
    let mut total_area = 0.0;
    for tri in &mesh.triangles {
        if tri.iter().any(|&v| (v as usize) < outer_offset) {
            continue;
        }
        if !tri.iter().all(|&v| valid[v as usize]) {
            continue;
        }
        let a = mesh.positions[tri[0] as usize];
        let b = mesh.positions[tri[1] as usize];
        let c = mesh.positions[tri[2] as usize];
        let area = 0.5 * (b - a).cross(c - a).length();
        if area <= 1e-12 {
            continue;
        }
        total_area += area;
        let m = tri.iter().map(|&v| values[v as usize] as f64).sum::<f64>() / 3.0;
        // 接触或穿透：间隙 ≤ 阈值（负值穿透必然计入）
        if m <= threshold {
            contact_area += area;
        }
    }
    if count == 0 {
        min_c = 0.0;
        max_c = 0.0;
    }
    let stats = HeatStats {
        min: min_c,
        max: max_c,
        mean: if count > 0 { sum_c / count as f64 } else { 0.0 },
        below_area: contact_area,
        total_area,
        count,
    };
    Ok(finish_heatmap(
        values,
        colors,
        threshold,
        "occlusion",
        stats,
    ))
}

/// 对网格做平面剖切：返回所有相交线段的端点（扁平 x1,y1,z1,x2,y2,z2,...）。
pub(crate) fn slice_segments(mesh: &TriMesh, origin: DVec3, normal: DVec3) -> Vec<f32> {
    let mut out: Vec<f32> = Vec::new();
    let n = normal.normalize_or_zero();
    if n.length_squared() < 0.5 || mesh.is_empty() {
        return out;
    }
    for tri in &mesh.triangles {
        let mut pts: [DVec3; 3] = [DVec3::ZERO; 3];
        let mut dist = [0.0f64; 3];
        for k in 0..3 {
            let p = mesh.positions[tri[k] as usize];
            pts[k] = p;
            dist[k] = (p - origin).dot(n);
        }
        let mut hits: Vec<DVec3> = Vec::new();
        for k in 0..3 {
            let a = pts[k];
            let b = pts[(k + 1) % 3];
            let da = dist[k];
            let db = dist[(k + 1) % 3];
            if (da <= 0.0 && db > 0.0) || (da > 0.0 && db <= 0.0) {
                let t = da / (da - db);
                hits.push(a + (b - a) * t);
            }
        }
        if hits.len() >= 2 {
            let p = hits[0];
            let q = hits[1];
            if p.distance_squared(q) > 1e-12 {
                out.extend_from_slice(&[
                    p.x as f32, p.y as f32, p.z as f32, q.x as f32, q.y as f32, q.z as f32,
                ]);
            }
        }
    }
    out
}

// ===========================================================================
// 四、CrownEditor 扩展：模型修整笔刷 / 变形 / 螺丝通道 / 检测 / 剖面
// ===========================================================================

fn folds(old: DVec3, a: DVec3, b: DVec3, c: DVec3) -> bool {
    let cross = (b - a).cross(c - a);
    !cross.is_finite() || cross.length_squared() < 1e-24 || cross.dot(old) <= 0.0
}

/// Thin triangles near a cusp can invert even for a small normal offset.
/// Backtrack only vertices incident to an invalid face, then check the
/// entire trial again. Never mutate the mesh or history during this search.
fn limit_deformation(mesh: &TriMesh, moved: &mut Vec<(u32, DVec3, DVec3)>) {
    let mut trial = mesh.positions.clone();
    let mut active = vec![false; trial.len()];
    for &(i, _, target) in moved.iter() {
        trial[i as usize] = target;
        active[i as usize] = true;
    }
    let faces: Vec<_> = mesh
        .triangles
        .iter()
        .enumerate()
        .filter_map(|(i, tri)| {
            if !tri.iter().any(|&v| active[v as usize]) {
                return None;
            }
            let old = mesh.triangle_cross(i);
            (old.length_squared() >= 1e-24).then_some((tri.map(|v| v as usize), old))
        })
        .collect();
    let mut limit = vec![false; trial.len()];
    for _ in 0..24 {
        limit.fill(false);
        let mut valid = true;
        for &([a, b, c], old) in &faces {
            if folds(old, trial[a], trial[b], trial[c]) {
                valid = false;
                limit[a] = true;
                limit[b] = true;
                limit[c] = true;
            }
        }
        if valid {
            break;
        }
        for (i, old, target) in moved.iter_mut() {
            if limit[*i as usize] {
                *target = old.lerp(*target, 0.5);
                if target.distance(*old) < 1e-7 {
                    *target = *old;
                }
                trial[*i as usize] = *target;
            }
        }
    }
    moved.retain(|(_, old, target)| old != target);
}

/// 几何折叠检查：被移动顶点涉及的所有三角面，法线不得翻转或退化。
fn check_no_fold(mesh: &TriMesh, moved: &[(u32, DVec3, DVec3)]) -> Result<(), JsValue> {
    if moved.is_empty() {
        return Ok(());
    }
    let mut moved_flag = vec![false; mesh.positions.len()];
    let mut trial = mesh.positions.clone();
    for &(i, _, target) in moved {
        moved_flag[i as usize] = true;
        trial[i as usize] = target;
    }
    for (fi, tri) in mesh.triangles.iter().enumerate() {
        if !tri.iter().any(|&v| moved_flag[v as usize]) {
            continue;
        }
        let old_cross = mesh.triangle_cross(fi);
        if old_cross.length_squared() < 1e-24 {
            continue;
        }
        let a = trial[tri[0] as usize];
        let b = trial[tri[1] as usize];
        let c = trial[tri[2] as usize];
        if folds(old_cross, a, b, c) {
            return Err(JsValue::from_str(
                "编辑幅度过大导致网格折叠，请减小力度或笔刷半径后重试",
            ));
        }
    }
    Ok(())
}

impl CrownEditor {
    // The cervical seam and both rims of every cut have mixed inner/outer triangles.
    fn protected(&self) -> Vec<bool> {
        let mut locked = vec![false; self.mesh.positions.len()];
        locked[..self.outer_offset].fill(true);
        for t in &self.mesh.triangles {
            if t.iter().any(|&v| (v as usize) < self.outer_offset) {
                for &v in t {
                    locked[v as usize] = true;
                }
            }
        }
        locked
    }

    fn constrain_shell(&self, moved: &mut Vec<(u32, DVec3, DVec3)>) {
        let Some(g) = &self.shell else { return };
        let locked = self.protected();
        let normals = self.mesh.vertex_normals();
        moved.retain_mut(|(i, p, q)| {
            let k = *i as usize;
            if locked[k]
                || super::point_polyline_distance(*p, &g.margin) < super::SCULPT_LOCK_DISTANCE_MM
            {
                return false;
            }
            let Some(start) = g.bvh.closest_point(&g.inner, *p) else {
                return false;
            };
            // Limit each step to less than the current clearance to avoid crossing the lining.
            let delta = (*q - *p).clamp_length_max(0.8 * start.distance);
            let mut scale = 1.;
            for _ in 0..10 {
                *q = *p + delta * scale;
                if let Some(h) = g.bvh.closest_point(&g.inner, *q) {
                    let min = g
                        .params
                        .required_thickness(h.point, normals[k], g.axis, &g.margin);
                    if h.distance >= min.min(start.distance) {
                        return (*q - *p).length() > 1e-7;
                    }
                }
                scale *= 0.5;
            }
            false
        });
    }

    fn record_undo(&mut self, entry: CrownUndo) {
        self.undo.push(entry);
        if self.undo.len() > SCULPT_HISTORY_LIMIT {
            self.undo.remove(0);
        }
    }

    fn apply_vertex_moves(&mut self, moved: &[(u32, DVec3, DVec3)]) -> EditMeshResult {
        let mut entry: Vec<(u32, DVec3)> = Vec::with_capacity(moved.len());
        for &(i, old, target) in moved {
            self.mesh.positions[i as usize] = target;
            entry.push((i, old));
        }
        self.record_undo(CrownUndo::Verts(entry));
        self.stroke_active = false;
        self.stroke_entry_open = false;
        self.result()
    }
}

/// 螺丝通道切割：用无限圆柱沿 `dir` 穿过 `origin` 减去牙冠材料，并把内外两个开口用
/// 圆柱壁（边界环之间的三角带）缝合，保持网格水密。
///
/// 返回切割后的网格；要求恰好形成两个靠近圆柱的边界环（外表面开口 + 内表面开口）。
#[cfg(not(target_arch = "wasm32"))]
fn cut_err(msg: impl Into<String>) -> JsValue {
    let m = msg.into();
    eprintln!("[cut_screw_channel error] {m}");
    panic!("{m}");
}

#[cfg(target_arch = "wasm32")]
fn cut_err(msg: impl Into<String>) -> JsValue {
    let m: String = msg.into();
    JsValue::from_str(&m)
}

fn cut_screw_channel(
    mesh: &TriMesh,
    offset: usize,
    origin: DVec3,
    dir: DVec3,
    radius: f64,
) -> Result<(TriMesh, usize), JsValue> {
    let radial = |p: DVec3| -> (f64, f64) {
        let w = p - origin;
        let t = w.dot(dir);
        let perp = w - dir * t;
        (perp.length(), t)
    };
    let inside: Vec<bool> = mesh
        .positions
        .iter()
        .map(|&p| radial(p).0 < radius)
        .collect();
    let inside_count = inside.iter().filter(|&&b| b).count();
    if inside_count < 6 {
        return Err(cut_err(
            "螺丝通道位置未落在牙冠网格上（圆柱范围内顶点过少），请重新在牙冠表面选择通道位置",
        ));
    }
    let mut kept: Vec<[u32; 3]> = Vec::new();
    let mut removed = 0usize;
    for tri in &mesh.triangles {
        if tri.iter().any(|&v| inside[v as usize]) {
            removed += 1;
        } else {
            kept.push(*tri);
        }
    }
    if removed == 0 || kept.len() < 12 {
        return Err(cut_err("螺丝通道切割失败：未移除有效牙冠面片"));
    }
    // 剩余网格的有向边：用于找边界环。
    let mut directed: HashSet<(u32, u32)> = HashSet::with_capacity(kept.len() * 3);
    for tri in &kept {
        for k in 0..3 {
            directed.insert((tri[k], tri[(k + 1) % 3]));
        }
    }
    let mut next: HashMap<u32, u32> = HashMap::new();
    for tri in &kept {
        for k in 0..3 {
            let a = tri[k];
            let b = tri[(k + 1) % 3];
            if !directed.contains(&(b, a)) {
                // 边界边 a -> b（只看靠近圆柱的切口）
                let (ra, _) = radial(mesh.positions[a as usize]);
                let (rb, _) = radial(mesh.positions[b as usize]);
                if ra < radius + 2.5 && rb < radius + 2.5 {
                    if next.insert(a, b).is_some() {
                        return Err(cut_err(
                            "螺丝通道切割失败：切口处网格非流形，请调整通道位置后重试",
                        ));
                    }
                }
            }
        }
    }
    // 追踪闭合边界环
    let mut visited: HashSet<u32> = HashSet::new();
    let mut loops: Vec<Vec<u32>> = Vec::new();
    let mut starts: Vec<u32> = next.keys().copied().collect();
    starts.sort_unstable();
    for start in starts {
        if visited.contains(&start) {
            continue;
        }
        let mut lp: Vec<u32> = Vec::new();
        let mut cur = start;
        loop {
            if !visited.insert(cur) {
                if cur == start {
                    break;
                }
                return Err(cut_err("螺丝通道切割失败：边界环异常"));
            }
            lp.push(cur);
            match next.get(&cur) {
                Some(&n) => cur = n,
                None => {
                    return Err(cut_err("螺丝通道切割失败：边界环未闭合"));
                }
            }
            if lp.len() > mesh.positions.len() {
                return Err(cut_err("螺丝通道切割失败：边界环过长"));
            }
        }
        if lp.len() >= 3 {
            loops.push(lp);
        }
    }
    if loops.len() != 2 {
        return Err(cut_err(&format!(
            "螺丝通道未能贯穿牙冠内外壁（切口边界环数量 {}，需要 2 个）；请调整位置 / 方向 / 半径后重试",
            loops.len()
        )));
    }
    if offset > 0 {
        let inside = |ring: &[u32]| ring.iter().all(|&v| (v as usize) < offset);
        let outside = |ring: &[u32]| ring.iter().all(|&v| (v as usize) >= offset);
        if !(inside(&loops[0]) && outside(&loops[1]) || outside(&loops[0]) && inside(&loops[1])) {
            return Err(cut_err("通道需贯穿内外面，请避开边缘及已有孔壁"));
        }
    }
    let (e1, e2) = orthonormal_basis(dir);
    // 绕轴角度
    let angle_of = |v: u32| -> f64 {
        let w = mesh.positions[v as usize] - origin;
        w.dot(e2).atan2(w.dot(e1))
    };
    // 两个切口环方向相反：取逆时针环反转后作为 X（其边为原边界边的反向），
    // 顺时针环按原序作为 Y；两者都沿“角度递减”方向遍历，逐点拉链缝合。
    let winding = |lp: &[u32]| -> f64 {
        let mut s = 0.0f64;
        for k in 0..lp.len() {
            let wa = mesh.positions[lp[k] as usize] - origin;
            let wb = mesh.positions[lp[(k + 1) % lp.len()] as usize] - origin;
            let (ax, ay) = (wa.dot(e1), wa.dot(e2));
            let (bx, by) = (wb.dot(e1), wb.dot(e2));
            s += (ax * by - ay * bx).atan2(ax * bx + ay * by);
        }
        s
    };
    let w0 = winding(&loops[0]);
    let w1 = winding(&loops[1]);
    let (icc, icw) = if w0 > 0.0 && w1 < 0.0 {
        (0usize, 1usize)
    } else if w1 > 0.0 && w0 < 0.0 {
        (1, 0)
    } else {
        return Err(cut_err(
            "螺丝通道切割失败：内外切口边界环方向不一致，请调整通道位置后重试",
        ));
    };
    let prepare = |lp: &[u32], reverse: bool| -> (Vec<u32>, Vec<f64>) {
        let mut verts: Vec<u32> = if reverse {
            lp.iter().rev().copied().collect()
        } else {
            lp.to_vec()
        };
        let n = verts.len();
        let raw: Vec<f64> = verts.iter().map(|&v| angle_of(v)).collect();
        // 从角度最大处开始，沿环方向解缠角度
        let mut start = 0usize;
        for k in 1..n {
            if raw[k] > raw[start] {
                start = k;
            }
        }
        verts.rotate_left(start);
        let mut ang = Vec::with_capacity(n);
        for k in 0..n {
            let kk = (start + k) % n;
            let v = raw[kk];
            if k == 0 {
                ang.push(v);
            } else {
                let prev = *ang.last().unwrap();
                let prev_raw = raw[(start + k - 1) % n];
                let mut d = v - prev_raw;
                while d > std::f64::consts::PI {
                    d -= std::f64::consts::TAU;
                }
                while d < -std::f64::consts::PI {
                    d += std::f64::consts::TAU;
                }
                ang.push(prev + d);
            }
        }
        (verts, ang)
    };
    let (x_loop, x_ang) = prepare(&loops[icc], true);
    let (y_loop, y_ang) = prepare(&loops[icw], false);
    let (nx, ny) = (x_loop.len(), y_loop.len());
    let mut strip: Vec<[u32; 3]> = Vec::with_capacity(nx + ny + 2);
    let mut i = 0usize;
    let mut j = 0usize;
    while i < nx || j < ny {
        let next_x = if i + 1 < nx {
            x_ang[i + 1]
        } else {
            x_ang[0] - std::f64::consts::TAU
        };
        let next_y = if j + 1 < ny {
            y_ang[j + 1]
        } else {
            y_ang[0] - std::f64::consts::TAU
        };
        let advance_x = if i >= nx {
            false
        } else if j >= ny {
            true
        } else {
            next_x >= next_y
        };
        if advance_x {
            let x0 = x_loop[i % nx];
            let x1 = x_loop[(i + 1) % nx];
            let y0 = y_loop[j % ny];
            strip.push([x0, x1, y0]);
            i += 1;
        } else {
            let x0 = x_loop[i % nx];
            let y0 = y_loop[j % ny];
            let y1 = y_loop[(j + 1) % ny];
            strip.push([x0, y1, y0]);
            j += 1;
        }
    }
    let mut out = TriMesh {
        positions: mesh.positions.clone(),
        triangles: kept,
    };
    out.triangles.extend(strip);
    // Compaction keeps the original ordering. The wall strip only connects existing rim vertices.
    let map = out.remove_unreferenced_vertices();
    let remaining = map[..offset].iter().filter(|&&v| v != u32::MAX).count();
    if !out.is_closed() {
        return Err(cut_err(
            "螺丝通道切割后网格未能保持水密，请调整通道位置或半径后重试",
        ));
    }
    Ok((out, remaining))
}

#[wasm_bindgen]
impl CrownEditor {
    /// 导出当前网格句柄（供切换到其他流程 / 叠加场景使用）。
    pub fn to_mesh(&self) -> ImportedMesh {
        ImportedMesh {
            mesh: self.mesh.clone(),
        }
    }

    /// 当前网格顶点数。
    #[wasm_bindgen(getter)]
    pub fn vertex_count(&self) -> u32 {
        self.mesh.positions.len() as u32
    }

    /// 数据修整：模型编辑笔刷（添加 / 去除 / 光滑 / 平滑）。
    ///
    /// * `kind`：`add`（沿法线添加材料）/ `remove`（沿法线去除材料）/
    ///   `smooth`（邻域 Laplacian 光滑）/ `flatten`（向局部平均平面拉平）；
    /// * `radius`：笔刷半径 0.3–8.0 mm；`strength`：力度 0.05–1.0。
    ///
    /// 真实顶点位移 + 折叠检查；每次调用写入一条撤销记录。
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_brush(
        &mut self,
        hit_x: f64,
        hit_y: f64,
        hit_z: f64,
        radius: f64,
        strength: f64,
        kind: &str,
    ) -> Result<EditMeshResult, JsValue> {
        if [hit_x, hit_y, hit_z, radius, strength]
            .iter()
            .any(|v| !v.is_finite())
        {
            return Err(JsValue::from_str("模型编辑参数包含非法数值"));
        }
        if !(0.3..=8.0).contains(&radius) {
            return Err(JsValue::from_str("笔刷半径超出允许范围（0.3–8.0 mm）"));
        }
        if !(0.05..=1.0).contains(&strength) {
            return Err(JsValue::from_str("笔刷力度超出允许范围（0.05–1.0）"));
        }
        let kind = kind.trim().to_ascii_lowercase();
        if !["add", "remove", "smooth", "flatten"].contains(&kind.as_str()) {
            return Err(JsValue::from_str(&format!(
                "不支持的模型编辑笔刷：{kind}（支持 add / remove / smooth / flatten）"
            )));
        }
        if self.mesh.is_empty() {
            return Err(JsValue::from_str("网格为空，无法编辑"));
        }
        if (kind == "smooth" || kind == "flatten") && self.adjacency.is_none() {
            self.adjacency = Some(build_vertex_adjacency(&self.mesh));
        }
        let hit = DVec3::new(hit_x, hit_y, hit_z);
        let r2 = radius * radius;
        let moved: Vec<(u32, DVec3, DVec3)> = {
            let mesh = &self.mesh;
            let positions = &mesh.positions;
            let normals = mesh.vertex_normals();
            let adjacency = self.adjacency.as_deref();
            let mut moved: Vec<(u32, DVec3, DVec3)> = Vec::new();
            match kind.as_str() {
                "add" | "remove" => {
                    let sign = if kind == "add" { 1.0 } else { -1.0 };
                    let step = 0.35 * strength;
                    for (i, p) in positions.iter().copied().enumerate() {
                        let d2 = (p - hit).length_squared();
                        if d2 >= r2 {
                            continue;
                        }
                        let fall = (1.0 - d2 / r2).powi(2);
                        if fall <= 1e-7 {
                            continue;
                        }
                        let n = normals[i].normalize_or_zero();
                        if n.length_squared() < 0.5 {
                            continue;
                        }
                        moved.push((i as u32, p, p + n * (sign * step * fall)));
                    }
                }
                "smooth" => {
                    let adj = adjacency.unwrap_or(&[]);
                    for (i, p) in positions.iter().copied().enumerate() {
                        let d2 = (p - hit).length_squared();
                        if d2 >= r2 {
                            continue;
                        }
                        let w = (1.0 - d2 / r2).powi(2) * strength;
                        if w <= 1e-7 {
                            continue;
                        }
                        let neighbors = match adj.get(i) {
                            Some(v) if !v.is_empty() => v,
                            _ => continue,
                        };
                        let avg = neighbors
                            .iter()
                            .map(|&j| positions[j as usize])
                            .sum::<DVec3>()
                            / neighbors.len() as f64;
                        let target = p + (avg - p) * w;
                        if target.distance(p) > 1e-7 {
                            moved.push((i as u32, p, target));
                        }
                    }
                }
                "flatten" => {
                    // 局部平均平面：笔刷内顶点的加权质心与加权平均法线。
                    let mut c_sum = DVec3::ZERO;
                    let mut w_sum = 0.0;
                    let mut n_sum = DVec3::ZERO;
                    for (i, p) in positions.iter().copied().enumerate() {
                        let d2 = (p - hit).length_squared();
                        if d2 >= r2 {
                            continue;
                        }
                        let w = (1.0 - d2 / r2).powi(2);
                        if w <= 1e-7 {
                            continue;
                        }
                        c_sum += p * w;
                        w_sum += w;
                        n_sum += normals[i].normalize_or_zero() * w;
                    }
                    if w_sum <= 1e-9 || n_sum.length_squared() < 1e-12 {
                        return Ok(self.result());
                    }
                    let plane_c = c_sum / w_sum;
                    let plane_n = n_sum.normalize();
                    for (i, p) in positions.iter().copied().enumerate() {
                        let d2 = (p - hit).length_squared();
                        if d2 >= r2 {
                            continue;
                        }
                        let w = (1.0 - d2 / r2).powi(2) * strength;
                        if w <= 1e-7 {
                            continue;
                        }
                        let proj = p - plane_n * ((p - plane_c).dot(plane_n));
                        let target = p + (proj - p) * w;
                        if target.distance(p) > 1e-7 {
                            moved.push((i as u32, p, target));
                        }
                    }
                }
                _ => unreachable!(),
            }
            moved
        };
        if moved.is_empty() {
            return Ok(self.result());
        }
        check_no_fold(&self.mesh, &moved)?;
        Ok(self.apply_vertex_moves(&moved))
    }

    /// 冠编辑：变形（膨隆 / 收窄 / 拉伸），以 `center` 为球心、`radius` 为作用范围，
    /// 沿给定轴 `(ax, ay, az)` 或表面法线进行真实顶点变形 + 折叠检查。
    ///
    /// * `kind`：`bulge`（沿法线膨隆，amount 为最大位移 mm，-2–2）/
    ///   `taper`（沿轴向收窄 / 外扩，amount 为径向比例，-0.6–0.6）/
    ///   `stretch`（沿轴向拉伸 / 压缩，amount 为比例，-0.6–1.0）。
    #[allow(clippy::too_many_arguments)]
    pub fn deform(
        &mut self,
        kind: &str,
        cx: f64,
        cy: f64,
        cz: f64,
        ax: f64,
        ay: f64,
        az: f64,
        radius: f64,
        amount: f64,
    ) -> Result<EditMeshResult, JsValue> {
        if [cx, cy, cz, ax, ay, az, radius, amount]
            .iter()
            .any(|v| !v.is_finite())
        {
            return Err(JsValue::from_str("变形参数包含非法数值"));
        }
        if !(0.5..=12.0).contains(&radius) {
            return Err(JsValue::from_str("变形范围超出允许范围（0.5–12.0 mm）"));
        }
        let kind = kind.trim().to_ascii_lowercase();
        let (lo, hi) = match kind.as_str() {
            "bulge" => (-2.0, 2.0),
            "taper" => (-0.6, 0.6),
            "stretch" => (-0.6, 1.0),
            _ => {
                return Err(JsValue::from_str(&format!(
                    "不支持的变形方式：{kind}（支持 bulge / taper / stretch）"
                )));
            }
        };
        if amount < lo || amount > hi {
            return Err(JsValue::from_str(&format!(
                "变形量超出允许范围（{lo}–{hi}）"
            )));
        }
        if amount.abs() < 1e-9 {
            return Ok(self.result());
        }
        if self.mesh.is_empty() {
            return Err(JsValue::from_str("网格为空，无法变形"));
        }
        let center = DVec3::new(cx, cy, cz);
        let axis_raw = DVec3::new(ax, ay, az);
        let axis = if axis_raw.length_squared() > 1e-18 {
            axis_raw.normalize()
        } else {
            DVec3::Z
        };
        let r2 = radius * radius;
        let moved: Vec<(u32, DVec3, DVec3)> = {
            let positions = &self.mesh.positions;
            let normals = self.mesh.vertex_normals();
            let mut moved: Vec<(u32, DVec3, DVec3)> = Vec::new();
            for (i, p) in positions.iter().copied().enumerate() {
                let d2 = (p - center).length_squared();
                if d2 >= r2 {
                    continue;
                }
                let w = (1.0 - d2 / r2).powi(2);
                if w <= 1e-7 {
                    continue;
                }
                let rel = p - center;
                let target = match kind.as_str() {
                    "bulge" => {
                        let n = normals[i].normalize_or_zero();
                        if n.length_squared() < 0.5 {
                            continue;
                        }
                        p + n * (amount * w)
                    }
                    "taper" => {
                        let axial = axis * rel.dot(axis);
                        let radial = rel - axial;
                        p + radial * (amount * w)
                    }
                    "stretch" => p + axis * (rel.dot(axis) * amount * w),
                    _ => unreachable!(),
                };
                if target.distance(p) > 1e-7 {
                    moved.push((i as u32, p, target));
                }
            }
            moved
        };
        if moved.is_empty() {
            return Ok(self.result());
        }
        let mut moved = moved;
        self.constrain_shell(&mut moved);
        limit_deformation(&self.mesh, &mut moved);
        if moved.is_empty() {
            return Err(JsValue::from_str("变形区域存在网格折叠，未修改牙冠"));
        }
        check_no_fold(&self.mesh, &moved)?;
        Ok(self.apply_vertex_moves(&moved))
    }

    /// Continue editing the actual cut/deformed surface. Keep one undo record per stroke.
    #[allow(clippy::too_many_arguments)]
    pub fn shell_brush(
        &mut self,
        mode: u8,
        x: f64,
        y: f64,
        z: f64,
        dx: f64,
        dy: f64,
        dz: f64,
        radius: f64,
        strength: f64,
    ) -> Result<EditMeshResult, JsValue> {
        let hit = DVec3::new(x, y, z);
        let delta = DVec3::new(dx, dy, dz);
        if self.shell.is_none()
            || mode > 4
            || !hit.is_finite()
            || !delta.is_finite()
            || delta.length() > 4.
            || !(0.3..=6.).contains(&radius)
            || !(0.05..=1.).contains(&strength)
        {
            return Err(JsValue::from_str("雕刻参数无效"));
        }
        let pos = &self.mesh.positions;
        let normals = self.mesh.vertex_normals();
        let near = (self.outer_offset..pos.len())
            .min_by(|&a, &b| {
                pos[a]
                    .distance_squared(hit)
                    .total_cmp(&pos[b].distance_squared(hit))
            })
            .ok_or_else(|| JsValue::from_str("外表面缺失"))?;
        let plane = normals[near];
        let adj = self
            .adjacency
            .get_or_insert_with(|| build_vertex_adjacency(&self.mesh));
        let mut moved = Vec::new();
        for i in self.outer_offset..pos.len() {
            let p = pos[i];
            let fall = 1. - p.distance_squared(hit) / radius.powi(2);
            if fall <= 0. {
                continue;
            }
            let normal = normals[i];
            let motion = match mode {
                1 => normal * 0.055,
                2 => -normal * 0.055,
                3 if !adj[i].is_empty() => {
                    let mean = adj[i].iter().map(|&v| pos[v as usize]).sum::<DVec3>()
                        / adj[i].len() as f64;
                    normal * (mean - p).dot(normal)
                }
                4 => plane * (hit - p).dot(plane).clamp(-0.08, 0.08),
                _ => delta,
            };
            moved.push((i as u32, p, p + motion * (strength * fall * fall)));
        }
        self.constrain_shell(&mut moved);
        limit_deformation(&self.mesh, &mut moved);
        if moved.is_empty() {
            return Err(JsValue::from_str("此处为受保护区域或没有有效位移"));
        }
        check_no_fold(&self.mesh, &moved)?;
        Ok(self.commit_stroke(&moved))
    }

    /// 冠编辑：螺丝通道（种植上部结构螺丝就位通道）。
    ///
    /// 以 `(ox, oy, oz)` 为圆柱轴线上一点、`(dx, dy, dz)` 为通道方向（默认咬合方向）、
    /// `radius` 为半径（0.5–3.5 mm），真实切除圆柱内牙冠材料并把内外开口缝合为圆柱壁，
    /// 保持网格水密（拓扑改变，整网格快照撤销）。
    #[allow(clippy::too_many_arguments)]
    pub fn screw_channel(
        &mut self,
        ox: f64,
        oy: f64,
        oz: f64,
        dx: f64,
        dy: f64,
        dz: f64,
        radius: f64,
    ) -> Result<EditMeshResult, JsValue> {
        if [ox, oy, oz, dx, dy, dz, radius]
            .iter()
            .any(|v| !v.is_finite())
        {
            return Err(JsValue::from_str("螺丝通道参数包含非法数值"));
        }
        if !(0.5..=3.5).contains(&radius) {
            return Err(JsValue::from_str("螺丝通道半径超出允许范围（0.5–3.5 mm）"));
        }
        let dir = DVec3::new(dx, dy, dz);
        if dir.length_squared() < 1e-18 {
            return Err(JsValue::from_str("螺丝通道方向无效"));
        }
        let dir = dir.normalize();
        let origin = DVec3::new(ox, oy, oz);
        let old = self.mesh.clone();
        let offset = self.outer_offset;
        let (next, remaining) = cut_screw_channel(&self.mesh, offset, origin, dir, radius)?;
        self.outer_offset = remaining;
        self.mesh = next;
        self.closed = self.mesh.is_closed();
        self.adjacency = None;
        self.record_undo(CrownUndo::Mesh(old, offset));
        self.stroke_active = false;
        self.stroke_entry_open = false;
        Ok(self.result())
    }

    /// 检测：壁厚热力图（沿内法线射线测厚，threshold 为过薄阈值 mm，0.05–5.0）。
    pub fn thickness_map(&self, threshold: f64) -> Result<HeatmapResult, JsValue> {
        if !(0.05..=5.0).contains(&threshold) {
            return Err(JsValue::from_str("厚度阈值超出允许范围（0.05–5.0 mm）"));
        }
        if let Some(g) = &self.shell {
            let distances = self.mesh.positions[self.outer_offset..]
                .iter()
                .map(|&p| {
                    g.bvh
                        .closest_point(&g.inner, p)
                        .map(|h| h.distance)
                        .ok_or_else(|| JsValue::from_str("内表面测距失败"))
                })
                .collect::<Result<Vec<_>, _>>()?;
            return shell_thickness(&self.mesh, self.outer_offset, &distances, threshold);
        }
        thickness_heatmap(&self.mesh, threshold)
    }

    /// 检测：咬合热力图（沿 `dir` 向对颌网格投射间隙，threshold 为接触阈值 mm）。
    pub fn occlusion_map(
        &self,
        opposing: &ImportedMesh,
        dx: f64,
        dy: f64,
        dz: f64,
        threshold: f64,
    ) -> Result<HeatmapResult, JsValue> {
        if [dx, dy, dz].iter().any(|v| !v.is_finite()) {
            return Err(JsValue::from_str("咬合方向无效"));
        }
        if !(0.01..=2.0).contains(&threshold) {
            return Err(JsValue::from_str("咬合接触阈值超出允许范围（0.01–2.0 mm）"));
        }
        let dir = DVec3::new(dx, dy, dz);
        if dir.length_squared() < 1e-18 {
            return Err(JsValue::from_str("咬合方向无效"));
        }
        let indices: Vec<usize> = (self.outer_offset..self.mesh.positions.len()).collect();
        occlusion_heatmap(
            &self.mesh,
            &opposing.mesh,
            dir.normalize(),
            threshold,
            &indices,
            self.outer_offset,
        )
    }

    /// 检测：剖面图解——平面 `(origin, normal)` 与网格相交的线段（扁平 x1,y1,z1,x2,y2,z2）。
    pub fn slice(
        &self,
        ox: f64,
        oy: f64,
        oz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
    ) -> Result<Float32Array, JsValue> {
        let seg = self.slice_vec(ox, oy, oz, nx, ny, nz)?;
        Ok(Float32Array::from(seg.as_slice()))
    }

    fn slice_vec(
        &self,
        ox: f64,
        oy: f64,
        oz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
    ) -> Result<Vec<f32>, JsValue> {
        let vals = [ox, oy, oz, nx, ny, nz];
        if vals.iter().any(|v| !v.is_finite()) {
            return Err(JsValue::from_str("剖面参数包含非法数值"));
        }
        Ok(slice_segments(
            &self.mesh,
            DVec3::new(ox, oy, oz),
            DVec3::new(nx, ny, nz),
        ))
    }

    /// 从 `(ox, oy, oz)` 沿 `(dx, dy, dz)` 投射射线：返回命中距离（mm），未命中返回 -1。
    pub fn raycast(&self, ox: f64, oy: f64, oz: f64, dx: f64, dy: f64, dz: f64) -> f64 {
        let origin = DVec3::new(ox, oy, oz);
        let dir = DVec3::new(dx, dy, dz);
        if !origin.is_finite() || !dir.is_finite() || dir.length_squared() < 1e-18 {
            return -1.0;
        }
        let dir = dir.normalize();
        let bvh = Bvh::build(&self.mesh);
        bvh.raycast(&self.mesh, origin, dir)
            .map(|h| h.t)
            .unwrap_or(-1.0)
    }

    /// 当前顶点数（含螺丝通道切割后的拓扑）。
    #[wasm_bindgen(getter)]
    pub fn triangle_count(&self) -> u32 {
        self.mesh.triangle_count() as u32
    }
}

// ===========================================================================
// 五、MarginTracerHandle 扩展：就位轴 / 边缘线下沉 / 牙冠检测
// ===========================================================================

#[wasm_bindgen]
impl MarginTracerHandle {
    /// 设置就位方向（单位向量）；之后重新识别边缘线 / 生成牙冠沿用新方向。
    pub fn set_axis(&mut self, ax: f64, ay: f64, az: f64) -> Result<Vec<f64>, JsValue> {
        let axis = DVec3::new(ax, ay, az);
        if !axis.is_finite() || axis.length_squared() < 1e-18 {
            return Err(JsValue::from_str("就位方向无效"));
        }
        let axis = axis.normalize();
        self.axis = [axis.x, axis.y, axis.z];
        Ok(vec![axis.x, axis.y, axis.z])
    }

    /// 边缘线下沉：把当前边缘线沿就位轴负方向移动 `depth` mm 并吸附回牙体表面，
    /// 再经 `MarginTracer::follow` 得到新的正式边缘线（旧牙冠缓存失效）。
    pub fn sink_margin(&mut self, depth: f64) -> Result<MarginResult, JsValue> {
        let margin = self
            .margin
            .clone()
            .ok_or_else(|| JsValue::from_str("请先识别边缘线，再执行边缘线下沉"))?;
        self.sink_resolved(margin, depth, 0.0, -1.0, true)
    }

    /// Commit only after both projection and sinking have succeeded. A failed
    /// operation must not invalidate a previously generated crown or the undo stack.
    pub fn sink_margin_on(
        &mut self,
        points: Vec<f64>,
        depth: f64,
    ) -> Result<MarginResult, JsValue> {
        let curve = super::parse_points(&points, "边缘线")?;
        if curve.len() < 3 {
            return Err(JsValue::from_str("边缘线点数不足"));
        }
        let margin = self.resolve_margin(&curve)?;
        self.sink_resolved(margin, depth, 0.0, -1.0, true)
    }

    /// Preview on a copied curve. A negative center selects the full margin.
    /// The UI commits these exact samples through the same history as point editing.
    pub fn preview_sink(
        &mut self,
        points: Vec<f64>,
        depth: f64,
        expansion: f64,
        center: f64,
    ) -> Result<MarginResult, JsValue> {
        if !(0.0..=1.0).contains(&expansion) || !(center == -1.0 || (0.0..=1.0).contains(&center)) {
            return Err(JsValue::from_str("外扩距离或局部范围无效"));
        }
        let curve = super::parse_points(&points, "边缘线")?;
        if curve.len() < 3 {
            return Err(JsValue::from_str("边缘线点数不足"));
        }
        let margin = self.resolve_margin(&curve)?;
        self.sink_resolved(margin, depth, expansion, center, false)
    }

    fn sink_resolved(
        &mut self,
        margin: dentcraft_design::Margin,
        depth: f64,
        expansion: f64,
        center: f64,
        commit: bool,
    ) -> Result<MarginResult, JsValue> {
        if !depth.is_finite() || !(0.05..=2.0).contains(&depth) {
            return Err(JsValue::from_str("边缘线下沉量超出允许范围（0.05–2.0 mm）"));
        }
        let axis = DVec3::from_array(self.axis).normalize_or_zero();
        let axis = if axis.length_squared() < 1e-24 {
            DVec3::Z
        } else {
            axis
        };
        let n = margin.points.len();
        let mut moved: Vec<DVec3> = Vec::with_capacity(n);
        let mut max_snap = 0.0f64;
        let centroid = margin.points.iter().copied().sum::<DVec3>() / n as f64;
        let mut lengths = vec![0.0; n + 1];
        for i in 0..n {
            lengths[i + 1] = lengths[i] + margin.points[i].distance(margin.points[(i + 1) % n]);
        }
        let mut weights = Vec::with_capacity(n);
        for (i, p) in margin.points.iter().enumerate() {
            let weight = if center < 0.0 {
                1.0
            } else {
                // Compact cosine falloff over a quarter of the closed arc, including the seam.
                let d = (lengths[i] / lengths[n].max(1e-9) - center).abs();
                let t = (8.0 * d.min(1.0 - d)).clamp(0.0, 1.0);
                0.5 + 0.5 * (std::f64::consts::PI * t).cos()
            };
            weights.push(weight);
            if weight == 0.0 {
                moved.push(*p);
                continue;
            }
            let radial = *p - centroid;
            let out = (radial - axis * radial.dot(axis)).normalize_or_zero();
            let q = *p + (out * expansion - axis * depth) * weight;
            let cp = self
                .bvh
                .closest_point(&self.mesh, q)
                .ok_or_else(|| JsValue::from_str("边缘线下沉失败：边缘线下方没有牙体表面"))?;
            if cp.distance > 1.2 {
                return Err(JsValue::from_str(&format!(
                    "边缘线下沉失败：边缘线下方 {depth:.2} mm 处没有连续牙体表面（偏离 {:.2} mm），请减小下沉量",
                    cp.distance
                )));
            }
            max_snap = max_snap.max(cp.distance);
            moved.push(cp.point);
        }
        // 轻度平滑（0.5 邻域平均），避免逐点吸附抖动
        let smoothed: Vec<DVec3> = (0..n)
            .map(|i| {
                let a = moved[(i + n - 1) % n];
                let b = moved[i];
                let c = moved[(i + 1) % n];
                b.lerp(b * 0.5 + (a + c) * 0.25, weights[i])
            })
            .collect();
        let new_margin = self.tracer.follow(&smoothed).map_err(|e| {
            JsValue::from_str(&format!(
                "边缘线下沉后跟随失败：{e}（请减小下沉量或检查边缘线）"
            ))
        })?;
        if commit {
            self.margin = Some(new_margin.clone());
            self.crown_cache = None;
        }
        let _ = max_snap;
        Ok(MarginResult::from_margin(&new_margin, axis))
    }

    /// 当前已生成牙冠的网格句柄（用于切换为自由网格编辑 / 导出）。
    pub fn fitted_editor(&self) -> Result<CrownEditor, JsValue> {
        let mut editor = super::make_crown_editor(&self.crown_mesh()?)?;
        let cache = self.crown_cache.as_ref().unwrap();
        let inner = cache.inner.mesh.clone();
        editor.outer_offset = cache.outer_offset;
        editor.shell = Some(super::ShellGuard {
            bvh: Bvh::build(&inner),
            inner,
            margin: cache.inner_margin.clone(),
            params: cache.build_params,
            axis: cache.inner.axis,
        });
        Ok(editor)
    }

    pub fn crown_mesh(&self) -> Result<ImportedMesh, JsValue> {
        let cache = self
            .crown_cache
            .as_ref()
            .ok_or_else(|| JsValue::from_str("请先生成内表面与牙冠"))?;
        Ok(ImportedMesh {
            mesh: cache.built.mesh.clone(),
        })
    }

    /// 检测：已生成牙冠的壁厚热力图（外表面顶点厚度来自到内表面的最近距离，threshold 为过薄阈值）。
    pub fn thickness_map(&mut self, threshold: f64) -> Result<HeatmapResult, JsValue> {
        if !(0.05..=5.0).contains(&threshold) {
            return Err(JsValue::from_str("厚度阈值超出允许范围（0.05–5.0 mm）"));
        }
        if self.crown_cache.is_none() {
            return Err(JsValue::from_str("请先生成内表面与牙冠，再检测厚度"));
        }
        MarginTracerHandle::ensure_sculpt_data(self.crown_cache.as_mut().unwrap());
        let cache = self.crown_cache.as_ref().unwrap();
        let mesh = &cache.built.mesh;
        let offset = cache.outer_offset;
        let sculpt = cache.sculpt.as_ref().unwrap();
        shell_thickness(mesh, offset, &sculpt.vertex_thickness, threshold)
    }

    /// 检测：已生成牙冠的咬合热力图（沿 `dir` 向对颌网格投射，threshold 为接触阈值 mm）。
    pub fn occlusion_map(
        &self,
        opposing: &ImportedMesh,
        dx: f64,
        dy: f64,
        dz: f64,
        threshold: f64,
    ) -> Result<HeatmapResult, JsValue> {
        if [dx, dy, dz].iter().any(|v| !v.is_finite()) {
            return Err(JsValue::from_str("咬合方向无效"));
        }
        if !(0.01..=2.0).contains(&threshold) {
            return Err(JsValue::from_str("咬合接触阈值超出允许范围（0.01–2.0 mm）"));
        }
        let dir = DVec3::new(dx, dy, dz);
        if dir.length_squared() < 1e-18 {
            return Err(JsValue::from_str("咬合方向无效"));
        }
        let cache = self
            .crown_cache
            .as_ref()
            .ok_or_else(|| JsValue::from_str("请先生成内表面与牙冠，再检测咬合"))?;
        let offset = cache.outer_offset;
        let indices: Vec<usize> = (offset..cache.built.mesh.positions.len()).collect();
        occlusion_heatmap(
            &cache.built.mesh,
            &opposing.mesh,
            dir.normalize(),
            threshold,
            &indices,
            offset,
        )
    }

    /// 检测：已生成牙冠的剖面图解——平面 `(origin, normal)` 与牙冠网格相交的线段。
    pub fn slice_crown(
        &self,
        ox: f64,
        oy: f64,
        oz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
    ) -> Result<Float32Array, JsValue> {
        let seg = self.slice_crown_vec(ox, oy, oz, nx, ny, nz)?;
        Ok(Float32Array::from(seg.as_slice()))
    }

    fn slice_crown_vec(
        &self,
        ox: f64,
        oy: f64,
        oz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
    ) -> Result<Vec<f32>, JsValue> {
        let vals = [ox, oy, oz, nx, ny, nz];
        if vals.iter().any(|v| !v.is_finite()) {
            return Err(JsValue::from_str("剖面参数包含非法数值"));
        }
        let cache = self
            .crown_cache
            .as_ref()
            .ok_or_else(|| JsValue::from_str("请先生成内表面与牙冠，再查看剖面"))?;
        Ok(slice_segments(
            &cache.built.mesh,
            DVec3::new(ox, oy, oz),
            DVec3::new(nx, ny, nz),
        ))
    }

    /// 用新网格重新导出（保留接口对称性；仅当牙冠存在）。
    pub fn crown_buffers(&self) -> Result<Float32Array, JsValue> {
        let cache = self
            .crown_cache
            .as_ref()
            .ok_or_else(|| JsValue::from_str("请先生成内表面与牙冠"))?;
        let (pos, _, _) = mesh_to_buffers(&cache.built.mesh);
        Ok(Float32Array::from(pos.as_slice()))
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl CrownEditor {
    /// 原生测试 / 探针读取剖面线段（WASM 下用 `slice()`）。
    pub fn native_slice(
        &self,
        ox: f64,
        oy: f64,
        oz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
    ) -> Result<Vec<f32>, JsValue> {
        self.slice_vec(ox, oy, oz, nx, ny, nz)
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl MarginTracerHandle {
    /// 原生测试 / 探针读取牙冠剖面线段（WASM 下用 `slice_crown()`）。
    pub fn native_slice_crown(
        &self,
        ox: f64,
        oy: f64,
        oz: f64,
        nx: f64,
        ny: f64,
        nz: f64,
    ) -> Result<Vec<f32>, JsValue> {
        self.slice_crown_vec(ox, oy, oz, nx, ny, nz)
    }
}
