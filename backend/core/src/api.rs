//! 面向 WASM 的扁平接口层。
//!
//! 任务 2：STL 导入。使用 DentCraft 的 `dentcraft-io::read_stl`
//! （二进制 + ASCII，位级焊接重合顶点）解析，再把网格以 typed array 交给前端。

use std::sync::{Arc, OnceLock};

use dentcraft_anatomy::{CrownParams as ShapeParams, crown};
use dentcraft_case::Fdi;
use dentcraft_design::{
    Crown, CrownParams as BuildParams, CrownPlacement, InnerSurface, InnerSurfaceParams, Margin,
    MarginTracer, auto_placement, build_crown, jaw_frame, occlusal_direction,
};
use dentcraft_io::{read_obj, read_ply, read_stl, write_obj, write_ply_binary, write_stl_binary};
use dentcraft_mesh::{Bvh, TriMesh, VertexAdjacency};
use glam::{DQuat, DVec3};
use js_sys::{Float32Array, Uint32Array};
use wasm_bindgen::prelude::*;

mod sample_arch;

/// Build the sample at the actual selected location. The opposite arch stays intact.
#[wasm_bindgen]
pub fn demo_jaw(tooth: u8, upper: bool) -> Result<Vec<u8>, JsValue> {
    use sample_arch::*;
    Fdi::new(tooth)
        .ok()
        .filter(|_| tooth / 10 <= 4 && tooth % 10 <= 8)
        .ok_or_else(|| JsValue::from_str("请选择恒牙牙位"))?;
    let (r, l) = if upper { (10, 20) } else { (40, 30) };
    let codes = |base: u8| std::array::from_fn::<_, 8, _>(|i| base + 1 + i as u8);
    let spec = ArchSpec {
        rx: if upper { 29.0 } else { 28.0 },
        ry: if upper { 34.0 } else { 33.0 },
        front: if upper { 1.0 } else { -1.0 },
        sides: [
            (205f64.to_radians(), codes(r)),
            (-25f64.to_radians(), codes(l)),
        ],
        prepared: Some(tooth),
    };
    let (mut arch, _) = build_arch(&spec, |code, _, tip| {
        if code == tooth {
            0.0
        } else {
            UPPER_OCCLUSAL_TOP - tip
        }
    });
    transform_mesh(&mut arch, |p| {
        if upper {
            DVec3::new(p.x, -p.y, UPPER_OCCLUSAL_TOP - p.z + 0.2)
        } else {
            p - DVec3::Z * UPPER_OCCLUSAL_TOP
        }
    });
    Ok(write_ply_binary(&arch))
}

mod brush;
mod edit_session;
mod occlusal;
mod draft;
mod imported_case;
mod imported_contacts;
mod refine;
mod tools;
mod partition;
use partition::WallPartition;
pub use tools::*;

/// Read-only snapshot. Handle clones share the mesh and its lazy indexes.
/// Merges, extractions and editor snapshots always go through `new` with fresh queries.
#[wasm_bindgen]
#[derive(Clone)]
pub struct ImportedMesh {
    mesh: Arc<TriMesh>,
    partition: Option<WallPartition>,
    queries: Arc<MeshQueries>,
}

#[derive(Default)]
struct MeshQueries {
    components: OnceLock<Components>,
    bvh: OnceLock<Arc<Bvh>>,
    adjacency: OnceLock<VertexAdjacency>,
}

impl ImportedMesh {
    fn new(mesh: TriMesh, partition: Option<WallPartition>) -> Self {
        Self {
            mesh: Arc::new(mesh),
            partition,
            queries: Arc::default(),
        }
    }

    fn components(&self) -> &Components {
        self.queries.components.get_or_init(|| vertex_components(&self.mesh))
    }

    fn bvh(&self) -> &Arc<Bvh> {
        self.queries.bvh.get_or_init(|| Arc::new(Bvh::build(&self.mesh)))
    }

    fn nearest_component(&self, point: DVec3) -> Option<u32> {
        if self.mesh.is_empty() || !point.is_finite() {
            return None;
        }
        let hit = self.bvh().closest_point(&self.mesh, point)?;
        let first = self.mesh.triangles[hit.triangle as usize][0];
        Some(self.components().labels[first as usize])
    }

    fn component_faces(&self, component: usize) -> &[u32] {
        let index = self.components();
        if component >= index.count() {
            return &[];
        }
        // Group face IDs only on demand. The stable order determines both FDI
        // tie breaks and the vertex order expected by preparation synchronisation.
        let faces = index.faces.get_or_init(|| {
            let mut cursor = index.offsets.clone();
            let mut grouped = vec![0; self.mesh.triangle_count()];
            for (fi, t) in self.mesh.triangles.iter().enumerate() {
                let slot = &mut cursor[index.labels[t[0] as usize] as usize];
                grouped[*slot] = fi as u32;
                *slot += 1;
            }
            grouped
        });
        &faces[index.offsets[component]..index.offsets[component + 1]]
    }
}

#[wasm_bindgen]
impl ImportedMesh {
    /// Component IDs follow the same first-face order as the FDI selector.
    pub fn component_labels(&self) -> Vec<u32> {
        self.components().labels.clone()
    }

    /// 顶点数量（焊接后）。
    #[wasm_bindgen(getter)]
    pub fn vertex_count(&self) -> u32 {
        self.mesh.vertex_count() as u32
    }

    /// 三角形数量。
    #[wasm_bindgen(getter)]
    pub fn triangle_count(&self) -> u32 {
        self.mesh.triangle_count() as u32
    }

    /// 包围盒：`[min_x, min_y, min_z, max_x, max_y, max_z]`，单位毫米。
    pub fn bounds(&self) -> Vec<f64> {
        match self.mesh.bounds() {
            Some(b) => vec![b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z],
            None => vec![0.0; 6],
        }
    }

    /// 顶点坐标（扁平 xyz，float32 供 Three.js 渲染）。
    pub fn positions(&self) -> Float32Array {
        let mut out = Vec::with_capacity(self.mesh.positions.len() * 3);
        for p in &self.mesh.positions {
            out.push(p.x as f32);
            out.push(p.y as f32);
            out.push(p.z as f32);
        }
        Float32Array::from(out.as_slice())
    }

    /// 三角形索引（扁平，uint32）。
    pub fn indices(&self) -> Uint32Array {
        let mut out = Vec::with_capacity(self.mesh.triangles.len() * 3);
        for t in &self.mesh.triangles {
            out.push(t[0]);
            out.push(t[1]);
            out.push(t[2]);
        }
        Uint32Array::from(out.as_slice())
    }

    /// 顶点法线（面积加权，float32 扁平 xyz）——供渲染使用。
    pub fn normals(&self) -> Float32Array {
        let normals = self.mesh.vertex_normals();
        let mut out = Vec::with_capacity(normals.len() * 3);
        for n in &normals {
            out.push(n.x as f32);
            out.push(n.y as f32);
            out.push(n.z as f32);
        }
        Float32Array::from(out.as_slice())
    }

    /// 沿给定方向最靠外的顶点坐标（用于自动种子点：预备体的咬合面顶点）。
    pub fn extreme_vertex(&self, axis_x: f64, axis_y: f64, axis_z: f64) -> Vec<f64> {
        let dir = DVec3::new(axis_x, axis_y, axis_z);
        let mut best = DVec3::ZERO;
        let mut best_dot = f64::NEG_INFINITY;
        for p in &self.mesh.positions {
            let d = p.dot(dir);
            if d > best_dot {
                best_dot = d;
                best = *p;
            }
        }
        vec![best.x, best.y, best.z]
    }

    /// 连通分片数量（按共享顶点连通）。
    ///
    /// 单颗预备体模型为 1；全牙列扫描中牙龈、各颗天然牙通常各为独立壳体（分片数 > 1），
    /// 此时需要先点选目标牙，只对选中牙进行边缘线识别与牙冠设计。
    #[wasm_bindgen(getter)]
    pub fn component_count(&self) -> u32 {
        self.components().count() as u32
    }

    /// 点选拾取：返回包含距离拾取点最近三角面的那个连通分片（保留原始坐标，毫米）。
    ///
    /// 用于全牙列模型"只对选中的那颗牙操作"：返回的分片可直接交给
    /// `make_margin_tracer`，边缘线识别、内表面与牙冠生成都只在该分片上计算，
    /// 输出坐标仍与整牙列模型一致，因此牙冠能直接显示在选中牙位上。
    pub fn extract_tooth(&self, x: f64, y: f64, z: f64) -> Result<ImportedMesh, JsValue> {
        if self.mesh.is_empty() {
            return Err(JsValue::from_str("模型为空，无法选择牙齿"));
        }
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            return Err(JsValue::from_str("点击位置无效"));
        }
        let component = self.nearest_component(DVec3::new(x, y, z))
            .ok_or_else(|| JsValue::from_str("模型表面定位失败，请重新点击目标牙"))?;
        self.extract_component(component)
    }

    /// 拾取点所在连通分片的编号（按最近三角面）；无效输入返回 -1。
    pub fn pick_component(&self, x: f64, y: f64, z: f64) -> i32 {
        self.nearest_component(DVec3::new(x, y, z))
            .and_then(|id| i32::try_from(id).ok())
            .unwrap_or(-1)
    }

    /// 提取指定编号的连通分片（原始坐标，毫米）。
    pub fn extract_component(&self, component: u32) -> Result<ImportedMesh, JsValue> {
        let faces = self.component_faces(component as usize);
        if faces.is_empty() {
            return Err(JsValue::from_str("指定的牙位分片不存在，请重新分析牙列"));
        }
        self.copy_faces(faces)
    }

    /// 牙列分析：自动识别牙齿分片并按 FDI 编号划分（返回 JSON 字符串）。
    pub fn analyze_dentition(&self) -> String {
        tools::analyze_dentition_json(self, false)
    }

    pub fn analyze_for_tooth(&self, tooth: u8) -> String {
        tools::analyze_dentition_json(self, (31..=48).contains(&tooth))
    }

    /// Restrict a continuous scan to connected triangles around the clicked prep.
    pub fn patch_faces(&self, x: f64, y: f64, z: f64, radius: f64) -> Result<Vec<u32>, JsValue> {
        use dentcraft_mesh::{grow_region, region_triangles};
        let p = DVec3::new(x, y, z);
        if !p.is_finite() || !(3.0..=14.0).contains(&radius) {
            return Err(JsValue::from_str("无效的定位点或范围"));
        }
        let m = &self.mesh;
        let hit = self.bvh()
            .closest_point(m, p)
            .ok_or_else(|| JsValue::from_str("未命中模型"))?;
        let mask = grow_region(
            m,
            self.queries.adjacency.get_or_init(|| VertexAdjacency::build(m)),
            &m.triangles[hit.triangle as usize],
            |_, v| m.positions[v as usize].distance_squared(hit.point) <= radius * radius,
        );
        Ok(region_triangles(m, &mask))
    }

    pub fn extract_patch(&self, faces: &[u32]) -> Result<ImportedMesh, JsValue> {
        if faces.len() < 24 || faces.len() > self.mesh.triangles.len() {
            return Err(JsValue::from_str("局部扫描点不足，请重新点选预备体中央"));
        }
        self.copy_faces(faces)
    }
}

impl ImportedMesh {
    fn copy_faces(&self, faces: &[u32]) -> Result<ImportedMesh, JsValue> {
        let mut patch = TriMesh::default();
        patch.triangles.reserve(faces.len());
        let mut map = vec![u32::MAX; self.mesh.positions.len()];
        for &i in faces {
            let t = self
                .mesh
                .triangles
                .get(i as usize)
                .ok_or_else(|| JsValue::from_str("局部扫描无效"))?;
            let ids = t.map(|v| {
                let id = &mut map[v as usize];
                if *id == u32::MAX {
                    *id = patch.positions.len() as u32;
                    patch.positions.push(self.mesh.positions[v as usize]);
                }
                *id
            });
            patch.triangles.push(ids);
        }
        Ok(Self::new(patch, None))
    }
}

struct Components {
    labels: Vec<u32>,
    offsets: Vec<usize>,
    faces: OnceLock<Vec<u32>>,
}

impl Components {
    fn count(&self) -> usize {
        self.offsets.len() - 1
    }
}

/// Connected by shared vertex, numbered by first triangle. Isolated vertices
/// remain unassigned (u32::MAX) and are excluded from the component count.
fn vertex_components(mesh: &TriMesh) -> Components {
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
    let mut offsets = vec![0];
    for t in &mesh.triangles {
        // After union all three vertices have the same root.
        let r = find(&mut parent, t[0]) as usize;
        if root_label[r] == u32::MAX {
            root_label[r] = (offsets.len() - 1) as u32;
            offsets.push(0);
        }
        offsets[root_label[r] as usize + 1] += 1;
    }
    for i in 1..offsets.len() {
        offsets[i] += offsets[i - 1];
    }
    let labels: Vec<u32> = (0..n)
        .map(|i| {
            let r = find(&mut parent, i as u32) as usize;
            root_label[r]
        })
        .collect();
    Components { labels, offsets, faces: OnceLock::new() }
}

#[cfg(test)]
mod import_cache_tests {
    use super::*;

    fn islands() -> ImportedMesh {
        // Triangle order differs from vertex order. The spare vertex must not
        // create a component or affect the extracted bounding boxes.
        ImportedMesh::new(
            TriMesh::new(
                vec![
                    DVec3::ZERO, DVec3::X, DVec3::Y, DVec3::X + DVec3::Y,
                    DVec3::X * 5., DVec3::X * 6., DVec3::new(5., 1., 0.),
                    DVec3::splat(900.),
                ],
                vec![[4, 5, 6], [0, 1, 2], [1, 3, 2]],
            ),
            None,
        )
    }

    #[test]
    fn component_numbering_and_face_order_survive_cached_queries() {
        let scan = islands();
        assert!(scan.queries.components.get().is_none());
        assert_eq!(scan.component_count(), 2);
        let mut labels = scan.component_labels();
        assert_eq!(labels, [1, 1, 1, 1, 0, 0, 0, u32::MAX]);
        labels[0] = 9;
        assert_eq!(scan.component_labels()[0], 1);
        assert!(scan.components().faces.get().is_none());
        assert!(scan.component_faces(usize::MAX).is_empty());
        assert_eq!(scan.pick_component(0.5, 0.5, 0.), 1);
        assert_eq!(scan.pick_component(5.1, 0.2, 0.), 0);
        assert!(scan.components().faces.get().is_none());
        assert_eq!(scan.component_faces(0), [0]);
        assert_eq!(scan.component_faces(1), [1, 2]);
        let picked = scan.extract_tooth(0.5, 0.5, 0.).unwrap();
        let by_id = scan.extract_component(1).unwrap();
        assert_eq!(picked.mesh, by_id.mesh);
        assert_eq!(picked.mesh.positions, scan.mesh.positions[..4]);
        assert_eq!(picked.mesh.triangles, [[0, 1, 2], [1, 3, 2]]);
        assert!(picked.queries.bvh.get().is_none());
        assert_eq!(picked.component_count(), 1);
        assert_eq!(picked.pick_component(0.5, 0.5, 0.), 0);
    }

    #[test]
    fn invalid_picks_skip_indexing_and_clones_release_shared_data() {
        let empty = ImportedMesh::new(TriMesh::default(), None);
        assert_eq!(empty.component_count(), 0);
        assert_eq!(empty.pick_component(0., 0., 0.), -1);
        assert!(empty.queries.bvh.get().is_none());
        let scan = islands();
        let copy = clone_mesh(&scan);
        assert_eq!(copy.pick_component(f64::NAN, 0., 0.), -1);
        assert_eq!(scan.pick_component(0., f64::INFINITY, 0.), -1);
        assert!(scan.queries.bvh.get().is_none());
        assert!(Arc::ptr_eq(&copy.mesh, &scan.mesh));
        assert!(Arc::ptr_eq(&copy.queries, &scan.queries));
        assert_eq!(scan.pick_component(5., 0., 0.), 0);
        let tree = Arc::downgrade(scan.bvh());
        assert!(Arc::ptr_eq(copy.bvh(), scan.bvh()));
        drop(scan);
        assert_eq!(copy.pick_component(0., 0., 0.), 1);
        assert!(tree.upgrade().is_some());
        drop(copy);
        assert!(tree.upgrade().is_none());
    }

    #[test]
    fn edits_and_merges_keep_original_snapshots_immutable() {
        let scan = islands();
        assert_eq!(scan.pick_component(5., 0., 0.), 0);
        let mut editor = make_crown_editor(&scan).unwrap();
        editor.transform(0., 0., 0., 5., 0., 0., 0., 0., 0., 1., 1.).unwrap();
        let moved = editor.to_mesh();
        assert!(moved.queries.bvh.get().is_none());
        assert_eq!(moved.pick_component(5., 0., 0.), 1);
        editor.undo().unwrap();
        assert_eq!(editor.to_mesh().pick_component(5., 0., 0.), 0);
        assert_eq!(moved.pick_component(5., 0., 0.), 1);
        let combined = merge_mesh(&scan, &moved);
        assert_eq!(combined.component_count(), 4);
        assert_eq!(combined.pick_component(10., 0., 0.), 2);
        assert_eq!(scan.component_count(), 2);
        assert_eq!(scan.pick_component(5., 0., 0.), 0);
    }

    #[test]
    fn patch_and_dentition_share_indexes_and_stable_fdi_labels() {
        let scan = open_mesh(&demo_jaw(26, true).unwrap(), "ply").unwrap();
        let analysis = scan.analyze_for_tooth(26);
        assert_eq!(analysis, scan.analyze_dentition());
        let report: serde_json::Value = serde_json::from_str(&analysis).unwrap();
        assert_eq!(report["components"], scan.component_count());
        let prep = report["teeth"].as_array().unwrap().iter()
            .find(|t| t["fdi"] == 26).unwrap();
        assert_eq!(prep["component"], 14);
        assert_eq!(prep["isPrep"], true);
        let tooth = scan.extract_component(14).unwrap();
        let p = tooth.mesh.positions[0];
        assert_eq!(scan.pick_component(p.x, p.y, p.z), 14);
        let tree = Arc::clone(scan.bvh());
        let faces = scan.patch_faces(p.x, p.y, p.z, 7.).unwrap();
        assert!(scan.queries.adjacency.get().is_some());
        assert_eq!(faces, scan.patch_faces(p.x, p.y, p.z, 7.).unwrap());
        assert!(Arc::ptr_eq(&tree, scan.bvh()));
        let patch = scan.extract_patch(&faces).unwrap();
        assert!(patch.queries.adjacency.get().is_none());
        assert!(patch.queries.bvh.get().is_none());
        assert_eq!(patch.triangle_count() as usize, faces.len());
    }
}

/// 归一化格式名：去掉前导点、统一小写（`auto` 表示按文件头自动识别）。
fn normalize_format(format: &str) -> String {
    format.trim().trim_start_matches('.').to_ascii_lowercase()
}

/// 按内容嗅探网格格式（前端已按扩展名告知时走显式路径，这里仅作容错）。
fn sniff_format(bytes: &[u8]) -> &'static str {
    let head = &bytes[..bytes.len().min(512)];
    if head.starts_with(b"ply") {
        return "ply";
    }
    if let Ok(text) = std::str::from_utf8(head) {
        let trimmed = text.trim_start_matches('\u{feff}').trim_start();
        let text_like = trimmed.lines().any(|l| {
            l.starts_with("v ")
                || l.starts_with("f ")
                || l.starts_with("# ")
                || l.starts_with("o ")
                || l.starts_with("mtllib ")
        });
        if text_like {
            return "obj";
        }
    }
    "stl"
}

/// 解析 STL / PLY / OBJ 字节流（真实解析器：`dentcraft-io`）。
///
/// STL 由解析器按位焊接重合顶点；PLY / OBJ 由文件自身共享顶点索引，但常见导出器会
/// 在接缝处复制顶点，这里再按 1e-6 mm 焊接一次，保证连通分片、曲率与邻接关系正确。
pub(crate) fn parse_mesh(bytes: &[u8], format: &str) -> Result<TriMesh, JsValue> {
    if bytes.is_empty() {
        return Err(JsValue::from_str("文件为空，无法解析"));
    }
    let requested = normalize_format(format);
    let fmt = if requested.is_empty() || requested == "auto" {
        sniff_format(bytes)
    } else {
        requested.as_str()
    };
    let mut mesh = match fmt {
        "stl" => read_stl(bytes).map_err(|e| JsValue::from_str(&format!("STL 解析失败：{e}")))?,
        "ply" => read_ply(bytes).map_err(|e| JsValue::from_str(&format!("PLY 解析失败：{e}")))?,
        "obj" => read_obj(bytes).map_err(|e| JsValue::from_str(&format!("OBJ 解析失败：{e}")))?,
        other => {
            return Err(JsValue::from_str(&format!(
                "不支持的模型格式：{other}（支持 STL / PLY / OBJ）"
            )));
        }
    };
    if fmt != "stl" {
        mesh.weld(1e-6);
    }
    if mesh.is_empty() {
        let label = fmt.to_ascii_uppercase();
        return Err(JsValue::from_str(&format!("{label} 中没有三角形面片")));
    }
    Ok(mesh)
}

/// 把网格编码为 STL（二进制）/ PLY（二进制）/ OBJ（文本）字节流。
fn encode_mesh(mesh: &TriMesh, format: &str) -> Result<Vec<u8>, JsValue> {
    if mesh.is_empty() {
        return Err(JsValue::from_str("模型为空，无法导出"));
    }
    match normalize_format(format).as_str() {
        "stl" => Ok(write_stl_binary(mesh)),
        "ply" => Ok(write_ply_binary(mesh)),
        "obj" => Ok(write_obj(mesh).into_bytes()),
        other => Err(JsValue::from_str(&format!(
            "不支持的导出格式：{other}（支持 STL / PLY / OBJ）"
        ))),
    }
}

/// 解析 STL 字节流（保留旧接口）。支持二进制与 ASCII，失败时返回中文错误信息。
#[wasm_bindgen]
pub fn open_stl(bytes: &[u8]) -> Result<ImportedMesh, JsValue> {
    open_mesh(bytes, "stl")
}

/// 解析模型文件字节流：`format` 为 `stl` / `ply` / `obj`（或 `auto` 按文件头识别）。
///
/// 对应 exocad 等牙科 CAD 常见的三种三角网格交换格式；解析后仍以统一
/// `ImportedMesh` 进入后续工作流（预备体扫描 → 边缘线 → 牙冠生成，或牙冠模型直接编辑）。
#[wasm_bindgen]
pub fn open_mesh(bytes: &[u8], format: &str) -> Result<ImportedMesh, JsValue> {
    let mesh = parse_mesh(bytes, format)?;
    let partition = WallPartition::read(bytes, &mesh);
    Ok(ImportedMesh::new(mesh, partition))
}

// ---------------------------------------------------------------------------
// 任务 3：边缘线识别（复用 dentcraft-design 的 MarginTracer）
// ---------------------------------------------------------------------------

fn loop_length_mm(points: &[DVec3]) -> f64 {
    let n = points.len();
    if n < 2 {
        return 0.0;
    }
    (0..n)
        .map(|i| points[(i + 1) % n].distance(points[i]))
        .sum()
}

/// 边缘线识别结果：等距采样点（原始网格坐标系，毫米）+ 边界顶点 + 周长 + 实际使用的插入轴。
#[wasm_bindgen]
pub struct MarginResult {
    points: Vec<f64>,
    vertices: Vec<u32>,
    point_count: u32,
    length_mm: f64,
    axis: [f64; 3],
}

#[cfg(not(target_arch = "wasm32"))]
impl MarginResult {
    /// 原生测试 / 探针读取边缘线坐标（WASM 下用 `points()`）。
    pub fn native_points(&self) -> &[f64] {
        &self.points
    }
}

impl MarginResult {
    fn from_margin(margin: &dentcraft_design::Margin, axis: DVec3) -> Self {
        let mut points = Vec::with_capacity(margin.points.len() * 3);
        for p in &margin.points {
            points.push(p.x);
            points.push(p.y);
            points.push(p.z);
        }
        Self {
            points,
            point_count: margin.points.len() as u32,
            length_mm: loop_length_mm(&margin.points),
            vertices: margin.vertices.clone(),
            axis: [axis.x, axis.y, axis.z],
        }
    }
}

#[wasm_bindgen]
impl MarginResult {
    /// 边缘线采样点（扁平 xyz，float32）。
    pub fn points(&self) -> Float32Array {
        let out: Vec<f32> = self.points.iter().map(|&v| v as f32).collect();
        Float32Array::from(out.as_slice())
    }

    /// 边缘线对应的网格边界顶点索引。
    pub fn vertices(&self) -> Uint32Array {
        Uint32Array::from(self.vertices.as_slice())
    }

    /// 采样点数量。
    #[wasm_bindgen(getter)]
    pub fn point_count(&self) -> u32 {
        self.point_count
    }

    /// 边缘线闭合周长（毫米）。
    #[wasm_bindgen(getter)]
    pub fn length_mm(&self) -> f64 {
        self.length_mm
    }

    /// 实际使用的插入轴（单位向量）。
    pub fn axis(&self) -> Vec<f64> {
        self.axis.to_vec()
    }
}

/// 距离边缘线折线小于该值的牙冠外表面顶点视为颈缘环带，参与缝合、不参与雕刻。
const SCULPT_LOCK_DISTANCE_MM: f64 = 1.0;
/// 雕刻撤销栈上限。
const SCULPT_HISTORY_LIMIT: usize = 100;

/// 外冠局部雕刻的辅助数据（首次雕刻时惰性构建；牙冠重新装配后作废重建）。
struct SculptData {
    // The same sparse entry travels between undo and redo. Never replay
    // mouse input against different ray hits or round a restored position.
    redo: Vec<(Vec<(u32, DVec3)>, f64)>,
    closed: bool,
    surface: brush::Surface,
    /// 外冠顶点（局部索引）到内表面的最近距离（毫米）。
    vertex_thickness: Vec<f64>,
    /// 首次进入雕刻时的外冠位置快照（重置雕刻用）。
    base_positions: Vec<DVec3>,
    /// 牙冠装配完成时的最小厚度（重置雕刻恢复）。
    base_min_thickness: f64,
    /// 迁移作为一笔撤销时，同时恢复新处方未雕刻时的接触实测值。
    refit_summary: Option<(String, Option<f64>)>,
}

// Eight coordinates/settings, two profile values and optionally a four-word
// barycentric pick. Local deformation also carries a seven-word handle pose.
fn valid_stream_sample(mode: u8, sample: &[f64]) -> bool {
    match mode {
        0 => matches!(sample.len(), 17 | 21),
        1..=5 => matches!(sample.len(), 10 | 14),
        _ => false,
    }
}

/// 最近一次牙冠生成的真实算法中间结果：变换/形态调整/雕刻都复用它。
struct CrownBuildCache {
    inner: InnerSurface,
    /// 内表面网格的 BVH（厚度约束的最近点查询）。
    inner_bvh: Bvh,
    /// 内表面边界（颈缘）折线：`required_thickness` 的厚度过渡距离基准。
    inner_margin: Vec<DVec3>,
    template_mesh: TriMesh,
    landmarks: dentcraft_anatomy::CrownLandmarks,
    template_cervical: Vec<u32>,
    /// `auto_placement` 得到的自动就位（变换的基准，也是形态调整后的新基准）。
    base_placement: CrownPlacement,
    /// 当前已确认的就位（初始等于自动就位，每次成功变换后更新）。
    placement: CrownPlacement,
    /// 当前牙位（形态调整时按同一牙位重建模板）。
    fdi: Fdi,
    /// 当前装配使用的厚度参数（雕刻厚度约束沿用）。
    build_params: BuildParams,
    /// 当前装配的牙冠（内表面 + 外冠 + 颈缘缝合）；雕刻直接修改其外冠顶点。
    built: Crown,
    /// 外冠顶点在 `built.mesh` 中的起始索引。
    outer_offset: usize,
    sculpt: Option<SculptData>,
    // User paint has a longer lifetime than the acceleration structures.
    paint: brush::Mask,
    /// 雕刻撤销栈：每项为该笔受影响顶点的 (全局顶点索引, 旧位置)。
    undo: Vec<Vec<(u32, DVec3)>>,
    /// 一次拖动（按下→抬起）视为一笔：期间的多段形变合并进同一条撤销记录。
    stroke_active: bool,
    /// 当前这一笔是否已经创建了撤销记录。
    stroke_entry_open: bool,
}

mod occlusal_fit;
mod constraint_fit;
mod patch_fit;
mod live_contacts;
mod crown_quality;
mod manufacturing;
mod refit_edits;

#[derive(Default, Clone)]
struct Prescription {
    process: manufacturing::Process,
    relief: manufacturing::Relief,
    shadow: Option<manufacturing::Shadow>,
    shadow_gap: Option<f64>,
    local: bool,
    patch_axis: Option<DVec3>,
    shoulder: Vec<DVec3>,
    // Open, measured proximal surfaces. Never substitute for closed FDI fragments.
    flanks: [Option<patch_fit::LocalFlank>; 2],
    profile: Option<[f64; 4]>,
    contacts: dentcraft_design::AdaptParams,
    scans: [Option<TriMesh>; 3],
    // Owned by the same prescription as its immutable reference scans. A new
    // prescription starts empty, and a failed refit restores the old indexes.
    scan_indexes: [std::cell::OnceCell<Bvh>; 3],
    report: String,
}

impl Prescription {
    fn scan_bvh(&self, slot: usize) -> Option<&Bvh> {
        let scan = self.scans.get(slot)?.as_ref()?;
        Some(self.scan_indexes[slot].get_or_init(|| Bvh::build(scan)))
    }

    /// Use a local arch tangent for the template X axis. DentCraft mirrors
    /// quadrants 2 and 4, so positive template X is distal in those quadrants.
    fn template_x(&self, fdi: Fdi, inner: &InnerSurface) -> Option<DVec3> {
        if self.local {
            return self.patch_axis;
        }
        let center = inner
            .boundary
            .iter()
            .map(|&i| inner.mesh.positions[i as usize])
            .sum::<DVec3>()
            / inner.boundary.len().max(1) as f64;
        let axis = inner.axis.try_normalize()?;
        let direction = |slot: usize| {
            let b = self.scans[slot].as_ref()?.bounds()?;
            let diff = (b.min + b.max) * 0.5 - center;
            let tangent = diff - axis * diff.dot(axis);
            if !(2.0..=18.0).contains(&tangent.length()) {
                return None;
            }
            tangent.try_normalize()
        };
        let mesial = match (direction(0), direction(1)) {
            (Some(m), Some(d)) if m.dot(d) < -0.3 => (m - d).try_normalize()?,
            (Some(m), None) => m,
            (None, Some(d)) => -d,
            _ => return None,
        };
        Some(if matches!(fdi.quadrant(), 2 | 4) {
            -mesial
        } else {
            mesial
        })
    }

    // Size the initial template to the available space before the bounded local
    // contact edits. The inner surface, margin and thickness constraints are unchanged.
    fn placement(
        &self,
        fdi: Fdi,
        inner: &InnerSurface,
        template: &TriMesh,
        cervical: &[u32],
    ) -> CrownPlacement {
        let hint = self.template_x(fdi, inner);
        let mut pose = auto_placement(inner, template, cervical, inner.axis, hint);
        let Some(x) = hint else { return pose };
        let Some(bounds) = template.bounds() else {
            return pose;
        };
        let center = pose.origin;
        let z = inner.axis;
        let y = z.cross(x);
        let width = (bounds.max.x - bounds.min.x) * pose.scale.x;
        let depth = (bounds.max.y - bounds.min.y) * pose.scale.y;
        let sign = if matches!(fdi.quadrant(), 2 | 4) {
            -1.0
        } else {
            1.0
        };
        let space = |slot: usize, dir: f64| {
            self.scans[slot]
                .as_ref()?
                .positions
                .iter()
                .filter_map(|p| {
                    let v = *p - center;
                    let side = v.dot(x) * dir;
                    (v.dot(z) > 0.0 && v.dot(y).abs() < depth * 0.44 && side > 0.0).then_some(side)
                })
                .min_by(f64::total_cmp)
        };
        if let (Some(m), Some(d)) = (space(0, sign), space(1, -sign)) {
            let available = m + d - 2.0 * self.contacts.proximal_contact;
            if width > 0.0 && (0.8..=1.5).contains(&(available / width)) {
                pose.scale.x *= (available / width).clamp(1.0, 1.22);
            }
        }
        if let Some(opp) = &self.scans[2] {
            let limit = opp
                .positions
                .iter()
                .filter_map(|p| {
                    let q = *p - center;
                    let h = q.dot(z);
                    (h > 0.0 && (q.dot(x) / width).powi(2) + (q.dot(y) / depth).powi(2) < 0.25)
                        .then_some(h)
                })
                .min_by(f64::total_cmp);
            let base = cervical
                .iter()
                .map(|&v| template.positions[v as usize].z)
                .sum::<f64>()
                / cervical.len().max(1) as f64;
            let height = (bounds.max.z - base) * pose.scale.z;
            if let Some(max_h) = limit
                && height > 0.0
            {
                pose.scale.z *=
                    ((max_h - self.contacts.occlusal_clearance) / height).clamp(0.90, 1.0);
            }
        }
        pose
    }

    // Use only a placement accepted by DentCraft's crown checks. If resizing
    // would fold a surface, relax axial sizing first, then the width adjustment.
    fn assemble(
        &self,
        fdi: Fdi,
        inner: &InnerSurface,
        template: &TriMesh,
        cervical: &[u32],
        params: &BuildParams,
    ) -> Result<(CrownPlacement, Crown), dentcraft_design::DesignError> {
        let pose = self.placement(fdi, inner, template, cervical);
        let build = |p| build_crown(inner, template, cervical, p, params).map(|c| (p, c));
        let first = build(pose);
        if first.is_ok() || self.template_x(fdi, inner).is_none() {
            return first;
        }
        let base = auto_placement(
            inner,
            template,
            cervical,
            inner.axis,
            self.template_x(fdi, inner),
        );
        if pose.scale.z != base.scale.z && pose.scale.x != base.scale.x {
            let mut wider = pose;
            wider.scale.z = base.scale.z;
            if let Ok(valid) = build(wider) {
                return Ok(valid);
            }
        }
        let candidate = if base.scale != pose.scale {
            build(base)
        } else {
            first
        };
        if candidate.is_err() && self.local && let Some(x) = self.patch_axis {
            // A world-X fallback turns posterior teeth across the arch. Keep
            // the occlusal axis and search narrowly about the measured tangent.
            for angle in [3.0_f64, -3., 6., -6., 10., -10.] {
                let tangent = DQuat::from_axis_angle(inner.axis,angle.to_radians()) * x;
                let mut next = auto_placement(inner, template, cervical, inner.axis, Some(tangent));
                next.scale.z *= pose.scale.z / base.scale.z;
                if let Ok(result) = build(next) {
                    return Ok(result);
                }
            }
        }
        candidate
    }

    fn fit(&mut self, inner: &InnerSurface, params: &BuildParams, crown: &mut Crown) {
        self.fit_with_placement(inner, params, crown, None)
    }

    fn fit_with_placement(
        &mut self,
        inner: &InnerSurface,
        params: &BuildParams,
        crown: &mut Crown,
        automatic: Option<(Fdi, &mut TriMesh, &[u32], &mut CrownPlacement)>,
    ) {
        self.shadow_gap = None;
        if self.local {
            self.fit_patch(inner, params, crown, automatic, true);
            return;
        }
        let [m, d, a] = &self.scans;
        if m.is_none() && d.is_none() && a.is_none() {
            self.report = "缺少匹配的邻牙和对颌，未调整接触。".into();
            return;
        }
        let mut trial = crown.clone();
        self.report = match self.adapt(&mut trial, inner, params, &self.contacts, false) {
            Ok((mut r, mut gap)) => {
                // Compare actual signed gaps after all mesh checks. Do not trade a
                // working contact on one side for a smaller error on the other.
                let errors = |r: &dentcraft_design::AdaptReport, gap: Option<f64>| {
                    [
                        r.mesial_contact
                            .map_or(0., |v| (v - self.contacts.proximal_contact).abs()),
                        r.distal_contact
                            .map_or(0., |v| (v - self.contacts.proximal_contact).abs()),
                        r.min_occlusal_distance
                            .map_or(0., |v| (self.contacts.occlusal_clearance - v).max(0.)),
                        gap.map_or(0., |d| (-d).max(0.)),
                    ]
                };
                let improves = |before: [f64; 4], after: [f64; 4]| {
                    after
                        .iter()
                        .zip(before)
                        .all(|(&new, old)| new < 0.0005 || new <= old)
                        && after.iter().sum::<f64>() < before.iter().sum::<f64>()
                };
                let adapt = |mesh: &mut Crown, radius| {
                    let settings = dentcraft_design::AdaptParams {
                        influence_radius: radius,
                        ..self.contacts
                    };
                    self.adapt(mesh, inner, params, &settings, false)
                };
                // Retry from the unmodified outer surface. Never accumulate the
                // displacement budget over multiple passes.
                for radius in [0.85, 3.0] {
                    let before = errors(&r, gap);
                    if before.iter().all(|&e| e < 0.0005) {
                        break;
                    }
                    let mut candidate = crown.clone();
                    if let Ok((next, next_gap)) = adapt(&mut candidate, radius)
                        && improves(before, errors(&next, next_gap))
                    {
                        gap = next_gap;
                        r = next;
                        trial = candidate;
                    }
                }
                // A strongly asymmetric gap may be beyond the local brush's
                // reach. Only automatic designs may move the template's origin.
                if let Some((fdi, template, cervical, pose)) = automatic
                    && let Some(x) = self.template_x(fdi, inner)
                    && errors(&r, gap).iter().any(|&v| v > 0.01)
                {
                    let delta =
                        |gap: Option<f64>| gap.map_or(0., |v| v - self.contacts.proximal_contact);
                    let sign = if matches!(fdi.quadrant(), 2 | 4) {
                        -1.
                    } else {
                        1.
                    };
                    let shift = (delta(r.mesial_contact) - delta(r.distal_contact)) * sign;
                    let open = [r.mesial_contact, r.distal_contact]
                        .into_iter()
                        .any(|g| delta(g) > 0.01);
                    let mut adjusted = *pose;
                    // Residuals are measured after local adaptation, so an open
                    // contact may need a larger template adjustment. Taper to
                    // zero for symmetric gaps and cap translation at 0.45 mm.
                    let correction = if open {
                        let amount = (shift.abs() * 2.).max((shift.abs() * 4.).min(0.35));
                        shift.signum() * amount.min(0.45)
                    } else {
                        (shift * 1.7).clamp(-0.45, 0.45)
                    };
                    adjusted.origin += x * correction;
                    if open {
                        adjusted.scale.x *= 1. + correction.abs() / 16.;
                    }
                    let height = template
                        .bounds()
                        .map_or(0., |b| (b.max.z - b.min.z) * pose.scale.z);
                    if height > 0. {
                        adjusted.scale.z *=
                            (1. - errors(&r, gap)[2] * 1.5 / height).clamp(0.94, 1.);
                    }
                    if let Ok(mut candidate) =
                        build_crown(inner, template, cervical, adjusted, params)
                        && let Ok((next, next_gap)) = adapt(
                            &mut candidate,
                            if open {
                                3.
                            } else {
                                self.contacts.influence_radius
                            },
                        )
                        && improves(errors(&r, gap), errors(&next, next_gap))
                    {
                        gap = next_gap;
                        *pose = adjusted;
                        r = next;
                        trial = candidate;
                    }
                }
                // First satisfy the hard lower bound and existing contacts.
                // Only then try to close a residual gap on a supported cusp.
                if let Some((candidate, next, next_gap)) = self.occlusal_candidate(
                    &trial, &crown.mesh, inner, params, &self.contacts, (r, gap),
                ) {
                    r = next;
                    gap = next_gap;
                    trial = candidate;
                }
                *crown = trial;
                self.shadow_gap = gap;
                self.segmented_report(&r)
            }
            Err(e) => format!("接触调整失败，保留未调整的牙冠。请复核间隙。{e}"),
        };
    }
}

/// 边缘线追踪器句柄（缓存在 Worker 中，网格不变时无需重复构建曲率缓存）。
#[wasm_bindgen]
pub struct MarginTracerHandle {
    tracer: Arc<MarginTracer>,
    mesh: Arc<TriMesh>,
    bvh: Arc<Bvh>,
    /// 最近一次识别 / 跟随得到的边缘线（供任务 4 的内表面与牙冠生成复用）。
    margin: Option<Margin>,
    /// 当前使用的插入轴（单位向量）。
    axis: [f64; 3],
    /// 最近一次成功生成的牙冠中间结果（供变换 / 形态 / 雕刻复用）。
    crown_cache: Option<CrownBuildCache>,
    /// 当前牙冠解剖形态参数（跨重新生成保留；`shape_crown` 更新）。
    shape: ShapeParams,
    prescription: Prescription,
    pending_prescription: Option<Prescription>,
}

/// 为已导入的网格构建边缘线追踪器（计算主曲率与 BVH 缓存）。
#[wasm_bindgen]
pub fn make_margin_tracer(mesh: &ImportedMesh) -> Result<MarginTracerHandle, JsValue> {
    let arc = Arc::clone(&mesh.mesh);
    let bvh = Arc::clone(mesh.bvh());
    let tracer = MarginTracer::new(arc.clone())
        .map_err(|e| JsValue::from_str(&format!("边缘线追踪器初始化失败：{e}")))?;
    Ok(MarginTracerHandle {
        tracer: Arc::new(tracer),
        mesh: arc,
        bvh,
        margin: None,
        axis: [0.0, 0.0, 1.0],
        crown_cache: None,
        shape: ShapeParams::default(),
        prescription: Prescription::default(),
        pending_prescription: None,
    })
}

impl MarginTracerHandle {
    // Both operations must use the visible curve, including after a surface rebuild.
    // Avoid re-projecting unchanged f32 round trips, but never ignore a real edit.
    fn saved_curve(&self, curve: &[DVec3]) -> Option<&Margin> {
        self.margin.as_ref().filter(|m| m.points.len() == curve.len()
            && m.points
                .iter()
                .zip(curve)
                .all(|(a, b)| a == b || a.as_vec3().as_dvec3() == *b)
        )
    }

    fn resolve_margin(&self, curve: &[DVec3]) -> Result<Margin, JsValue> {
        if let Some(m) = self.saved_curve(curve) {
            return Ok(m.clone());
        }
        self.tracer
            .follow(curve)
            .map_err(|e| JsValue::from_str(&format!("边缘线跟随失败：{e}")))
    }
}

#[wasm_bindgen]
impl MarginTracerHandle {
    /// Rebuild surface queries after a model brush, retaining the current axis and template.
    pub fn replace_preparation(&mut self, mesh: &ImportedMesh) -> Result<(), JsValue> {
        let next = make_margin_tracer(mesh)?;
        self.tracer = next.tracer;
        self.mesh = next.mesh;
        self.bvh = next.bvh;
        self.margin = None;
        self.crown_cache = None;
        Ok(())
    }

    /// Configure the next design. The base gap applies at the seal, the full gap above the transition.
    pub fn set_profile(
        &mut self,
        base: f64,
        smooth: f64,
        edge: f64,
        angle: f64,
        proximal: f64,
        occlusal: f64,
    ) -> Result<(), JsValue> {
        for (v, lo, hi) in [
            (base, 0., 0.5),
            (smooth, 0., 3.),
            (edge, 0.03, 1.),
            (angle, 10., 85.),
            (proximal, -0.5, 1.),
            (occlusal, -0.5, 2.),
        ] {
            if !v.is_finite() || v < lo || v > hi {
                return Err(JsValue::from_str("设计参数超出范围"));
            }
        }
        self.pending_prescription = Some(Prescription {
            profile: Some([base, smooth, edge, angle]),
            contacts: dentcraft_design::AdaptParams {
                proximal_contact: proximal,
                influence_radius: 1.5,
                max_move: 1.4,
                occlusal_clearance: occlusal,
            },
            ..Prescription::default()
        });
        Ok(())
    }

    pub fn set_local_scan(&mut self, local: bool) {
        self.pending_prescription
            .as_mut()
            .unwrap_or(&mut self.prescription)
            .local = local;
    }

    pub fn set_contact_scan(&mut self, slot: usize, scan: &ImportedMesh) -> Result<(), JsValue> {
        let rx = self
            .pending_prescription
            .as_mut()
            .unwrap_or(&mut self.prescription);
        let item = rx
            .scans
            .get_mut(slot)
            .ok_or_else(|| JsValue::from_str("接触面编号错误"))?;
        *item = Some((*scan.mesh).clone());
        rx.scan_indexes[slot].take();
        Ok(())
    }

    pub fn contact_report(&self) -> String {
        self.prescription.report.clone()
    }

    /// 点到模型表面的最近距离（毫米）——用于检查边缘线/控制点是否贴合牙体表面。
    pub fn surface_distance(&self, x: f64, y: f64, z: f64) -> f64 {
        self.bvh
            .closest_point(&self.mesh, DVec3::new(x, y, z))
            .map(|c| c.distance)
            .unwrap_or(f64::NAN)
    }

    /// Conform only the arc moved by this stroke. DentCraft's follow() routes
    /// mesh edges but preserves the input coordinates used to build the rim.
    /// Keep the previous crown intact until the caller commits this edit.
    pub fn project_margin_edit(
        &self,
        before: Vec<f64>,
        after: Vec<f64>,
    ) -> Result<Vec<f32>, JsValue> {
        let source = parse_points(&before, "原边缘线")?;
        let mut curve = parse_points(&after, "边缘线")?;
        if source.len() != curve.len() {
            return Err(JsValue::from_str("边缘线采样点已改变，请重新拖动"));
        }
        for (p, previous) in curve.iter_mut().zip(source) {
            if *p != previous {
                *p = self
                    .bvh
                    .closest_point(&self.mesh, *p)
                    .ok_or_else(|| JsValue::from_str("无法将控制点吸附到当前牙面"))?
                    .point;
            }
        }
        Ok(curve
            .into_iter()
            .flat_map(|p| p.as_vec3().to_array())
            .collect())
    }

    /// 自动提议边缘线。
    ///
    /// `seed` 为模型表面上的种子点（通常由用户点击目标牙）；`axis` 为插入轴。
    /// 若沿给定轴失败，会自动尝试反向轴（插入轴的两个朝向等价），并在结果的
    /// `axis()` 中返回实际使用的方向。
    pub fn propose_margin(
        &mut self,
        seed_x: f64,
        seed_y: f64,
        seed_z: f64,
        axis_x: f64,
        axis_y: f64,
        axis_z: f64,
    ) -> Result<MarginResult, JsValue> {
        let seed = DVec3::new(seed_x, seed_y, seed_z);
        let axis = DVec3::new(axis_x, axis_y, axis_z);
        if !seed.is_finite() || !axis.is_finite() || axis.length_squared() < 1e-24 {
            return Err(JsValue::from_str("种子点或插入轴无效"));
        }
        let axis = axis.normalize();
        let result = match self.tracer.propose(seed, axis) {
            Ok(margin) => Some((margin, axis)),
            Err(_) => match self.tracer.propose(seed, -axis) {
                Ok(margin) => Some((margin, -axis)),
                Err(first_err) => {
                    let _ = first_err;
                    None
                }
            },
        };
        match result {
            Some((margin, used_axis)) => {
                self.margin = Some(margin.clone());
                self.axis = [used_axis.x, used_axis.y, used_axis.z];
                self.crown_cache = None;
                Ok(MarginResult::from_margin(&margin, used_axis))
            }
            None => Err(JsValue::from_str("无法识别边缘线：请点击目标牙表面后重试")),
        }
    }

    /// 跟随一条编辑后的闭合曲线，吸附到牙体表面得到正式边缘线（复用 `MarginTracer::follow`）。
    /// 拖动控制点后调用，结果作为后续内表面与牙冠生成的边界。
    pub fn follow_margin(&mut self, points: Vec<f64>) -> Result<MarginResult, JsValue> {
        let curve = parse_points(&points, "边缘线")?;
        if curve.len() < 12 {
            return Err(JsValue::from_str("边缘线点数不足，至少需要 12 个采样点"));
        }
        let margin = self
            .tracer
            .follow(&curve)
            .map_err(|e| JsValue::from_str(&format!("边缘线跟随失败：{e}")))?;
        let axis = DVec3::from_array(self.axis).normalize_or_zero();
        let axis = if axis.length_squared() < 1e-24 {
            DVec3::Z
        } else {
            axis
        };
        self.margin = Some(margin.clone());
        self.crown_cache = None;
        Ok(MarginResult::from_margin(&margin, axis))
    }
}

/// 估算咬合方向（默认插入轴）：先尝试完整牙弓坐标系，退化为咬合方向，最后退回 Z 轴。
#[wasm_bindgen]
pub fn estimate_axis(mesh: &ImportedMesh) -> Vec<f64> {
    let axis = jaw_frame(&mesh.mesh)
        .ok()
        .and_then(|f| f.occlusal.try_normalize())
        .or_else(|| {
            occlusal_direction(&mesh.mesh)
                .ok()
                .and_then(|a| a.try_normalize())
        })
        .unwrap_or(DVec3::Z);
    vec![axis.x, axis.y, axis.z]
}

// ---------------------------------------------------------------------------
// 任务 4：内表面 + 参数化牙冠生成（复用 dentcraft-design / dentcraft-anatomy）
// ---------------------------------------------------------------------------

fn parse_points(flat: &[f64], what: &str) -> Result<Vec<DVec3>, JsValue> {
    if flat.len() < 9 || flat.len() % 3 != 0 {
        return Err(JsValue::from_str(&format!("{what}点数据格式错误")));
    }
    let mut out = Vec::with_capacity(flat.len() / 3);
    for chunk in flat.chunks_exact(3) {
        let v = DVec3::new(chunk[0], chunk[1], chunk[2]);
        if !v.is_finite() {
            return Err(JsValue::from_str(&format!("{what}点包含非法数值")));
        }
        out.push(v);
    }
    Ok(out)
}

/// 对闭合边缘线做拉普拉斯光顺（`passes` 轮，松弛系数 `lambda`）：
/// 用于消除手动拖动控制点引入的局部折角，使颈缘肩台（cervical ledge）可被真实算法构建。
/// 闭合曲线求和保持质心不变，平滑后仍由 `MarginTracer::follow` 吸附回牙体表面。
fn smooth_closed_curve(points: &[DVec3], passes: usize, lambda: f64) -> Vec<DVec3> {
    let n = points.len();
    if n < 3 || passes == 0 {
        return points.to_vec();
    }
    let mut cur = points.to_vec();
    let mut next = cur.clone();
    for _ in 0..passes {
        for i in 0..n {
            let a = cur[(i + n - 1) % n];
            let b = cur[(i + 1) % n];
            next[i] = cur[i] + ((a + b) * 0.5 - cur[i]) * lambda;
        }
        std::mem::swap(&mut cur, &mut next);
    }
    cur
}

fn mesh_to_buffers(mesh: &TriMesh) -> (Vec<f32>, Vec<u32>, Vec<f32>) {
    let mut pos = Vec::with_capacity(mesh.positions.len() * 3);
    for p in &mesh.positions {
        pos.push(p.x as f32);
        pos.push(p.y as f32);
        pos.push(p.z as f32);
    }
    let mut idx = Vec::with_capacity(mesh.triangles.len() * 3);
    for t in &mesh.triangles {
        idx.push(t[0]);
        idx.push(t[1]);
        idx.push(t[2]);
    }
    let mut nrm = Vec::with_capacity(mesh.positions.len() * 3);
    for n in mesh.vertex_normals() {
        nrm.push(n.x as f32);
        nrm.push(n.y as f32);
        nrm.push(n.z as f32);
    }
    (pos, idx, nrm)
}

/// 内表面 + 牙冠生成结果（真实算法输出，原始网格坐标系，毫米）。
#[wasm_bindgen]
pub struct DesignResult {
    inner_positions: Vec<f32>,
    inner_indices: Vec<u32>,
    inner_normals: Vec<f32>,
    crown_positions: Vec<f32>,
    crown_indices: Vec<u32>,
    crown_normals: Vec<f32>,
    inner_triangles: u32,
    inner_vertices: u32,
    crown_triangles: u32,
    crown_vertices: u32,
    min_thickness_mm: f64,
    thickened_area_mm2: f64,
    max_thickening_mm: f64,
    crown_closed: bool,
    margin_points: Vec<f32>,
    axis: [f64; 3],
    /// 牙冠就位参数（真实算法使用的 `CrownPlacement`）：
    /// `[origin(3), occlusal(3), mesial(3), scale(3)]`。
    placement: [f64; 12],
}

#[wasm_bindgen]
impl DesignResult {
    /// 内表面顶点坐标（扁平 xyz，float32）。
    pub fn inner_positions(&self) -> Float32Array {
        Float32Array::from(self.inner_positions.as_slice())
    }

    /// 内表面三角形索引。
    pub fn inner_indices(&self) -> Uint32Array {
        Uint32Array::from(self.inner_indices.as_slice())
    }

    /// 内表面顶点法线。
    pub fn inner_normals(&self) -> Float32Array {
        Float32Array::from(self.inner_normals.as_slice())
    }

    /// 牙冠顶点坐标（扁平 xyz，float32）。
    pub fn crown_positions(&self) -> Float32Array {
        Float32Array::from(self.crown_positions.as_slice())
    }

    /// 牙冠三角形索引。
    pub fn crown_indices(&self) -> Uint32Array {
        Uint32Array::from(self.crown_indices.as_slice())
    }

    /// 牙冠顶点法线。
    pub fn crown_normals(&self) -> Float32Array {
        Float32Array::from(self.crown_normals.as_slice())
    }

    /// 实际用于生成内表面的边缘线采样点（跟随/吸附后的结果）。
    pub fn margin_points(&self) -> Float32Array {
        Float32Array::from(self.margin_points.as_slice())
    }

    #[wasm_bindgen(getter)]
    pub fn inner_triangle_count(&self) -> u32 {
        self.inner_triangles
    }

    #[wasm_bindgen(getter)]
    pub fn inner_vertex_count(&self) -> u32 {
        self.inner_vertices
    }

    #[wasm_bindgen(getter)]
    pub fn crown_triangle_count(&self) -> u32 {
        self.crown_triangles
    }

    #[wasm_bindgen(getter)]
    pub fn crown_vertex_count(&self) -> u32 {
        self.crown_vertices
    }

    /// 牙冠外表面实测最小厚度（毫米，CrownReport.min_thickness）。
    #[wasm_bindgen(getter)]
    pub fn min_thickness_mm(&self) -> f64 {
        self.min_thickness_mm
    }

    /// 被厚度矫正改变的外表面面积（平方毫米）。
    #[wasm_bindgen(getter)]
    pub fn thickened_area_mm2(&self) -> f64 {
        self.thickened_area_mm2
    }

    /// 厚度矫正过程的最大顶点位移（毫米）。
    #[wasm_bindgen(getter)]
    pub fn max_thickening_mm(&self) -> f64 {
        self.max_thickening_mm
    }

    /// 牙冠网格是否水密封闭。
    #[wasm_bindgen(getter)]
    pub fn crown_closed(&self) -> bool {
        self.crown_closed
    }

    /// 实际使用的插入轴（单位向量）。
    pub fn axis(&self) -> Vec<f64> {
        self.axis.to_vec()
    }

    /// 当前牙冠就位参数：`[origin(3), occlusal(3), mesial(3), scale(3)]`。
    /// origin 为模板颈缘中心的像（也是前端变换手柄的旋转/缩放枢轴）。
    pub fn placement(&self) -> Vec<f64> {
        self.placement.to_vec()
    }
}

// This snapshot belongs to a single successful design RPC. Reject a different
// tooth, margin or template topology and use the normal fit in that case.
fn replay_template(
    data: &[f64],
    fdi: Fdi,
    margin: &[DVec3],
    template: &TriMesh,
    cervical: &[u32],
) -> Option<(CrownPlacement, TriMesh)> {
    let start = 14 + margin.len() * 3;
    let end = start + template.positions.len() * 3;
    // Legacy snapshots only store positions. A versioned suffix requests
    // deterministic edge flips, never arbitrary connectivity from the client.
    let flipped = data.get(end..) == Some(&[patch_fit::REMESH_V1][..]);
    if (!flipped && data.len() != end)
        || data[0] != fdi.code() as f64
        || data[1] != margin.len() as f64
        || data.iter().any(|v| !v.is_finite())
        || margin
            .iter()
            .zip(data[14..start].chunks_exact(3))
            .any(|(p, q)| *p != DVec3::from_slice(q))
    {
        return None;
    }
    let pose = CrownPlacement {
        origin: DVec3::from_slice(&data[2..5]),
        occlusal: DVec3::from_slice(&data[5..8]),
        mesial: DVec3::from_slice(&data[8..11]),
        scale: DVec3::from_slice(&data[11..14]),
    };
    if pose.scale.min_element() <= 0.
        || !pose.occlusal.is_normalized()
        || !pose.mesial.is_normalized()
    {
        return None;
    }
    let mut mesh = template.clone();
    for (p, xyz) in mesh.positions.iter_mut().zip(data[start..end].chunks_exact(3)) {
        *p = DVec3::from_slice(xyz);
    }
    if flipped && !patch_fit::remesh_template(&mut mesh, cervical, pose.scale) {
        return None;
    }
    Some((pose, mesh))
}

fn placement_array(p: &CrownPlacement) -> [f64; 12] {
    [
        p.origin.x,
        p.origin.y,
        p.origin.z,
        p.occlusal.x,
        p.occlusal.y,
        p.occlusal.z,
        p.mesial.x,
        p.mesial.y,
        p.mesial.z,
        p.scale.x,
        p.scale.y,
        p.scale.z,
    ]
}

/// 由真实算法输出装配 `DesignResult`（任务 4 初始生成与任务 5 变换重算共用）。
fn build_design_result(
    inner_mesh: &TriMesh,
    built: &Crown,
    margin: &Margin,
    axis: DVec3,
    placement: CrownPlacement,
) -> DesignResult {
    let (ip, ii, inr) = mesh_to_buffers(inner_mesh);
    let (cp, ci, cnr) = mesh_to_buffers(&built.mesh);
    let mut mp = Vec::with_capacity(margin.points.len() * 3);
    for p in &margin.points {
        mp.push(p.x as f32);
        mp.push(p.y as f32);
        mp.push(p.z as f32);
    }
    DesignResult {
        inner_positions: ip,
        inner_indices: ii,
        inner_normals: inr,
        inner_triangles: inner_mesh.triangle_count() as u32,
        inner_vertices: inner_mesh.vertex_count() as u32,
        crown_positions: cp,
        crown_indices: ci,
        crown_normals: cnr,
        crown_triangles: built.mesh.triangle_count() as u32,
        crown_vertices: built.mesh.vertex_count() as u32,
        min_thickness_mm: built.report.min_thickness,
        thickened_area_mm2: built.report.thickened_area,
        max_thickening_mm: built.report.max_thickening,
        crown_closed: built.mesh.is_closed(),
        margin_points: mp,
        axis: [axis.x, axis.y, axis.z],
        placement: placement_array(&placement),
    }
}

/// 把 `DesignError` 转成带中文原因与处理建议的错误信息。
fn crown_error(prefix: &str, e: &dentcraft_design::DesignError) -> JsValue {
    let detail = e.to_string();
    let hint = match e {
        dentcraft_design::DesignError::CrownThickness { .. } => {
            "牙冠最小厚度无法满足要求，请减小调整幅度或恢复自动就位后重试"
        }
        dentcraft_design::DesignError::CrownIntersection => {
            "牙冠发生折叠或与预备体/内表面干涉，请减小调整幅度后重试"
        }
        dentcraft_design::DesignError::InvalidCrownSurface
        | dentcraft_design::DesignError::UnsupportedCrownOutline
        | dentcraft_design::DesignError::InvalidParameter(_) => {
            "牙冠就位/形态超出算法支持范围，请恢复默认后重试"
        }
        _ => "请调整参数后重试",
    };
    JsValue::from_str(&format!("{prefix}：{hint}（{detail}）"))
}

/// 点到闭合折线的最近距离（毫米）。
fn point_polyline_distance(p: DVec3, poly: &[DVec3]) -> f64 {
    let n = poly.len();
    let mut best = f64::INFINITY;
    for i in 0..n {
        let a = poly[i];
        let b = poly[(i + 1) % n];
        let edge = b - a;
        let t = ((p - a).dot(edge) / edge.length_squared().max(1e-18)).clamp(0.0, 1.0);
        best = best.min(p.distance(a + edge * t));
    }
    best
}

impl MarginTracerHandle {
    /// 缓存一次完整装配（内表面 + 模板 + 牙冠），重置雕刻状态。
    #[allow(clippy::too_many_arguments)]
    fn store_design(
        &mut self,
        fdi: Fdi,
        inner: InnerSurface,
        template_mesh: TriMesh,
        landmarks: dentcraft_anatomy::CrownLandmarks,
        template_cervical: Vec<u32>,
        base_placement: CrownPlacement,
        placement: CrownPlacement,
        built: Crown,
        build_params: BuildParams,
    ) {
        let inner_bvh = Bvh::build(&inner.mesh);
        let inner_margin: Vec<DVec3> = inner
            .boundary
            .iter()
            .map(|&v| inner.mesh.positions[v as usize])
            .collect();
        let outer_offset = inner.mesh.positions.len();
        let paint = match self.crown_cache.as_mut() {
            Some(old) if old.fdi == fdi && old.outer_offset == outer_offset
                && old.built.mesh.vertex_count() == built.mesh.vertex_count()
                && old.built.mesh.triangles == built.mesh.triangles => std::mem::take(&mut old.paint),
            _ => brush::Mask::default(),
        };
        self.crown_cache = Some(CrownBuildCache {
            inner,
            inner_bvh,
            inner_margin,
            template_mesh,
            landmarks,
            template_cervical,
            base_placement,
            placement,
            fdi,
            build_params,
            built,
            outer_offset,
            sculpt: None,
            paint,
            undo: Vec::new(),
            stroke_active: false,
            stroke_entry_open: false,
        });
    }

    /// 用真实算法重新装配缓存中的模板/就位，并写入缓存（变换、重置雕刻共用）。
    fn assemble_cached(
        &mut self,
        template_mesh: TriMesh,
        template_cervical: Vec<u32>,
        base_placement: CrownPlacement,
        placement: CrownPlacement,
        build_params: BuildParams,
        error_prefix: &str,
    ) -> Result<(), JsValue> {
        let cache = self
            .crown_cache
            .as_ref()
            .ok_or_else(|| JsValue::from_str("请先生成内表面与牙冠"))?;
        let mut built = build_crown(
            &cache.inner,
            &template_mesh,
            &template_cervical,
            placement,
            &build_params,
        )
        .map_err(|e| crown_error(error_prefix, &e))?;
        self.prescription
            .fit(&cache.inner, &build_params, &mut built);
        occlusal::sample_cap(&mut built.mesh, cache.outer_offset);
        let cache = self.crown_cache.as_mut().unwrap();
        cache.paint.check_rebuild(&cache.built.mesh, &built.mesh)?;
        cache.template_mesh = template_mesh;
        cache.template_cervical = template_cervical;
        cache.base_placement = base_placement;
        cache.placement = placement;
        cache.build_params = build_params;
        cache.outer_offset = cache.inner.mesh.positions.len();
        cache.built = built;
        cache.sculpt = None;
        cache.undo.clear();
        cache.stroke_active = false;
        cache.stroke_entry_open = false;
        Ok(())
    }

    /// 由缓存装配结果生成 `DesignResult`（内表面 + 当前牙冠 + 实测厚度）。
    fn design_result_from_cache(&self) -> Result<DesignResult, JsValue> {
        let cache = self
            .crown_cache
            .as_ref()
            .ok_or_else(|| JsValue::from_str("请先生成内表面与牙冠"))?;
        let margin = self
            .margin
            .as_ref()
            .ok_or_else(|| JsValue::from_str("边缘线数据已失效，请重新生成内表面与牙冠"))?;
        let axis = DVec3::from_array(self.axis).normalize_or_zero();
        let axis = if axis.length_squared() < 1e-24 {
            DVec3::Z
        } else {
            axis
        };
        Ok(build_design_result(
            &cache.inner.mesh,
            &cache.built,
            margin,
            axis,
            cache.placement,
        ))
    }

    /// 惰性构建雕刻辅助数据（逐顶点厚度、法线、锁定环带、快照）。
    fn ensure_sculpt_data(cache: &mut CrownBuildCache) {
        if cache.sculpt.is_some() {
            return;
        }
        let offset = cache.outer_offset;
        let outer_count = cache.built.mesh.positions.len().saturating_sub(offset);
        let mut thickness = vec![0.0; outer_count];
        for (i, distance) in thickness.iter_mut().enumerate() {
            let p = cache.built.mesh.positions[offset + i];
            if let Some(c) = cache.inner_bvh.closest_point(&cache.inner.mesh, p) {
                *distance = c.distance;
            }
        }
        let base_positions = cache.built.mesh.positions[offset..].to_vec();
        let base_min_thickness = cache.built.report.min_thickness;
        cache.sculpt = Some(SculptData {
            redo: Vec::new(),
            closed: cache.built.mesh.is_closed(),
            surface: brush::Surface::new(
                &cache.built.mesh,
                offset,
                &cache.inner_margin,
                &tools::anatomical_vertices(cache),
            ).with_paint(&cache.paint),
            vertex_thickness: thickness,
            base_positions,
            base_min_thickness,
            refit_summary: None,
        });
    }
}

#[wasm_bindgen]
impl MarginTracerHandle {
    /// 生成内表面与参数化牙冠（真实算法）。
    ///
    /// * `margin_points`：当前边缘线采样点（拖动后的曲线）；若与已识别的边缘线一致则直接复用，
    ///   否则先调用 `follow` 吸附成正式边缘线。
    /// * `tooth_code`：FDI 牙位编号（11–48）。
    /// * `cement_gap`：粘接间隙（mm）；`seal_width`：边缘封闭宽度（mm）。
    /// * `min_occlusal` / `min_wall`：咬合面 / 轴壁最小厚度（mm）。
    /// * `grid_step`：内表面网格步长（mm，0.01–0.1）。
    pub fn design_crown(
        &mut self,
        margin_points: Vec<f64>,
        tooth_code: u8,
        cement_gap: f64,
        seal_width: f64,
        min_occlusal: f64,
        min_wall: f64,
        grid_step: f64,
    ) -> Result<DesignResult, JsValue> {
        self.design_with_template(
            margin_points,
            tooth_code,
            cement_gap,
            seal_width,
            min_occlusal,
            min_wall,
            grid_step,
            None,
        )
    }

    /// Cache only the fitted template of this successful design, never the editable
    /// shell. The candidate worker rebuilds the intaglio and checks the mesh anew.
    pub fn fitted_template(&self) -> Option<Vec<f64>> {
        if !self.prescription.local {
            return None;
        }
        let cache = self.crown_cache.as_ref()?;
        let margin = &self.margin.as_ref()?.points;
        let mut data = vec![cache.fdi.code() as f64, margin.len() as f64];
        data.extend(placement_array(&cache.base_placement));
        for point in margin.iter().chain(&cache.template_mesh.positions) {
            data.extend(point.to_array());
        }
        let mut source = crown(cache.fdi, &self.shape).mesh;
        if source.triangles != cache.template_mesh.triangles {
            if source.positions.len() != cache.template_mesh.positions.len() {
                return None;
            }
            source.positions.clone_from(&cache.template_mesh.positions);
            patch_fit::remesh_template(&mut source, &cache.template_cervical, cache.base_placement.scale);
            if source.triangles != cache.template_mesh.triangles {
                return None;
            }
            data.push(patch_fit::REMESH_V1);
        }
        Some(data)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn design_with_template(
        &mut self,
        margin_points: Vec<f64>,
        tooth_code: u8,
        cement_gap: f64,
        seal_width: f64,
        min_occlusal: f64,
        min_wall: f64,
        grid_step: f64,
        fitted: Option<Vec<f64>>,
    ) -> Result<DesignResult, JsValue> {
        // A failed re-generation must leave contact review and subsequent editing
        // bound to the last successful design, including its original scans.
        let previous = self
            .pending_prescription
            .take()
            .map(|next| std::mem::replace(&mut self.prescription, next));
        let result = self.generate(
            margin_points,
            tooth_code,
            cement_gap,
            seal_width,
            min_occlusal,
            min_wall,
            grid_step,
            fitted,
            None,
        );
        if result.is_err()
            && let Some(previous) = previous
        {
            self.prescription = previous;
        }
        result
    }

    #[allow(clippy::too_many_arguments)]
    fn generate(
        &mut self,
        margin_points: Vec<f64>,
        tooth_code: u8,
        cement_gap: f64,
        seal_width: f64,
        min_occlusal: f64,
        min_wall: f64,
        grid_step: f64,
        fitted: Option<Vec<f64>>,
        manual_pose: Option<&CrownBuildCache>,
    ) -> Result<DesignResult, JsValue> {
        let curve = parse_points(&margin_points, "边缘线")?;
        if curve.len() < 3 {
            return Err(JsValue::from_str("边缘线点数不足，无法生成修复体"));
        }
        let fdi = Fdi::new(tooth_code)
            .map_err(|_| JsValue::from_str(&format!("无效的牙位编号：{tooth_code}")))?;
        for (name, v, lo, hi) in [
            ("粘接间隙", cement_gap, 0.0, 0.5),
            ("边缘封闭宽度", seal_width, 0.0, 3.0),
            ("咬合面最小厚度", min_occlusal, 0.3, 3.0),
            ("轴壁最小厚度", min_wall, 0.3, 3.0),
            ("网格步长", grid_step, 0.01, 0.1),
        ] {
            if !v.is_finite() || v < lo || v > hi {
                return Err(JsValue::from_str(&format!(
                    "{name}超出允许范围（{lo}–{hi} mm）"
                )));
            }
        }

        // 1) 复用已保存曲线的精度，按可见边缘线构建选区边界。
        let base_margin = self.stored_curve(&curve)?;
        let axis = DVec3::from_array(self.axis).normalize_or_zero();
        let axis = if axis.length_squared() < 1e-24 {
            DVec3::Z
        } else {
            axis
        };
        let mut inner_params = InnerSurfaceParams {
            cement_gap,
            margin_seal_width: seal_width,
            grid_step,
            ..InnerSurfaceParams::default()
        };
        // 参数化牙冠模板（DentCraft anatomy 库，32 颗恒牙；形态参数由 shape_crown 持久化）。
        let mut template = crown(fdi, &self.shape);
        let mut crown_params = BuildParams::new(min_occlusal, min_wall);
        if let Some([base, smooth, edge, angle]) = self.prescription.profile {
            if edge > min_wall.min(min_occlusal) || base > cement_gap {
                return Err(JsValue::from_str("请检查边缘厚度、最小厚度和粘接剂间隙"));
            }
            inner_params.seal_gap = base;
            inner_params.transition_width = smooth;
            crown_params.margin_thickness = edge;
            // Equivalent cervical transition length, not a planar cut at a constant angle.
            crown_params.thickness_ramp = ((min_wall - edge) * angle.to_radians().tan()).max(0.1);
        }

        // 2)–5) 逐级光顺重试：手动单点/局部拖动边缘线可能引入局部折角，导致
        // `build_crown` 的颈缘肩台（cervical ledge）无法构建或内表面失败；
        // 此时对边缘线做拉普拉斯光顺（每轮 1 次、λ=0.5）并重新跟随牙面后重试，
        // 直到生成成功或达到上限——保证用户拖动后的牙冠仍能按真实算法生成。
        const MAX_SMOOTH_RETRIES: usize = 12;
        let mut work = base_margin.points.clone();
        let mut attempt = 0usize;
        loop {
            let cand = if attempt == 0 {
                base_margin.clone()
            } else {
                work = smooth_closed_curve(&work, 1, 0.5);
                self.tracer
                    .follow(&work)
                    .map_err(|e| JsValue::from_str(&format!("边缘线跟随失败：{e}")))?
            };
            let retry = attempt + 1 < MAX_SMOOTH_RETRIES;
            // Use the very same visible curve, region and axis as survey_margin.
            // A failed seat may not be smoothed away or bypassed by a template replay.
            self.surface_deviation(&cand)?;
            let region = self.preparation(&cand, axis)?;
            tools::check_before_inner(&self.mesh, &region, &cand, axis, &inner_params)?;

            // 3) 内表面（真实算法：倒凹填补 + 粘接间隙 + 边缘封闭）。
            let mut relief = manufacturing::Relief::default();
            let bur = self.prescription.process.bur;
            let inner = match dentcraft_design::inner::inner_surface_with_relief(
                &self.mesh,
                &region,
                &cand.points,
                axis,
                &inner_params,
                |inner, distances| {
                    let Some(radius) = bur else { return Ok(None) };
                    let lifts = manufacturing::ball_relief(inner, distances, seal_width, radius)?;
                    relief = manufacturing::Relief::measure(inner, &lifts);
                    Ok(Some(lifts))
                },
            ) {
                Ok(inner) => inner,
                Err(dentcraft_design::DesignError::RefinementLimit) if bur.is_some() => {
                    return Err(JsValue::from_str(
                        "切削内面计算量超限，请复核车针半径和网格步长",
                    ));
                }
                Err(e) => {
                    if retry {
                        attempt += 1;
                        continue;
                    }
                    let detail = e.to_string();
                    let hint = if detail.contains("undercut") || detail.contains("overhang") {
                        "边缘线处存在倒凹或悬突，请拖动控制点使边缘线贴合牙体颈部后重试"
                    } else if detail.contains("converge") {
                        "内表面网格未能收敛，可尝试调整网格步长或边缘线后重试"
                    } else {
                        "请检查边缘线与预备体后重试"
                    };
                    return Err(JsValue::from_str(&format!(
                        "内表面生成失败：{hint}（{detail}）"
                    )));
                }
            };

            // 4) 自动放置 + 装配（厚度矫正 / 颈缘缝合 / 自交检测都在 build_crown 内完成）。
            self.prescription.set_local_frame(&self.mesh, &inner, fdi);
            self.prescription.relief = relief;
            self.prescription.shadow =
                manufacturing::Shadow::from_scan(&self.prescription, &inner, fdi, &self.mesh);
            // A confirmed manual pose is a constraint. An ordinary local fit
            // snapshot is only an acceleration hint and may fall back to auto.
            let replay = if let Some(old) = manual_pose {
                Some((old.placement, old.template_mesh.clone()))
            } else {
                fitted.as_deref().filter(|_| self.prescription.local)
                    .and_then(|data| replay_template(data, fdi, &cand.points, &template.mesh, &template.cervical))
            };
            if let Some((pose, mesh)) = replay
                && let Ok(mut built) = build_crown(&inner, &mesh, &template.cervical, pose, &crown_params)
            {
                self.prescription.fit(&inner, &crown_params, &mut built);
                occlusal::sample_cap(&mut built.mesh, inner.mesh.vertex_count());
                self.margin = Some(cand.clone());
                let result = build_design_result(&inner.mesh, &built, &cand, axis, pose);
                self.store_design(
                    fdi,
                    inner,
                    mesh,
                    template.landmarks,
                    template.cervical,
                    manual_pose.map_or(pose, |old| old.base_placement),
                    pose,
                    built,
                    crown_params,
                );
                return Ok(result);
            }
            if manual_pose.is_some() {
                return Err(JsValue::from_str("新参数下无法安全保留已确认的牙冠位置，已保留原设计"));
            }
            let (mut placement, mut built) = match self.prescription.assemble(
                fdi,
                &inner,
                &template.mesh,
                &template.cervical,
                &crown_params,
            ) {
                Ok(pair) => pair,
                Err(e) => {
                    if retry {
                        attempt += 1;
                        continue;
                    }
                    return Err(JsValue::from_str(&format!("牙冠生成失败：{e}")));
                }
            };

            self.prescription.fit_with_placement(
                &inner,
                &crown_params,
                &mut built,
                Some((fdi, &mut template.mesh, &template.cervical, &mut placement)),
            );
            occlusal::sample_cap(&mut built.mesh, inner.mesh.vertex_count());
            // 成功：缓存本次成功使用的边缘线与算法中间结果。
            self.margin = Some(cand.clone());
            let result = build_design_result(&inner.mesh, &built, &cand, axis, placement);
            self.store_design(
                fdi,
                inner,
                template.mesh,
                template.landmarks,
                template.cervical,
                placement,
                placement,
                built,
                crown_params,
            );
            return Ok(result);
        }
    }

    /// 任务 5：对已生成的牙冠施加变换（平移 / 旋转 / 缩放）并重新执行装配算法。
    ///
    /// 复用任务 4 缓存的内表面与参数化模板，只把变换作用到 `CrownPlacement` 上，
    /// 再调用 `build_crown` 重新做颈缘适配、厚度矫正与自交/水密认证——因此返回的是
    /// 算法重新生成的真实牙冠网格与实测厚度，而不是前端对旧网格的几何变换。
    ///
    /// * `tx/ty/tz`：世界坐标平移（毫米）；`qx/qy/qz/qw`：旋转四元数（绕当前就位原点）；
    /// * `uniform_scale`：等比缩放系数（0.5–2.0）；
    /// * `min_occlusal` / `min_wall`：重建时使用的咬合面 / 轴壁最小厚度（毫米）；
    /// * `reset_first`：为 true 时忽略已确认的变换，从自动就位重新开始（恢复自动就位）。
    #[allow(clippy::too_many_arguments)]
    pub fn transform_crown(
        &mut self,
        tx: f64,
        ty: f64,
        tz: f64,
        qx: f64,
        qy: f64,
        qz: f64,
        qw: f64,
        uniform_scale: f64,
        min_occlusal: f64,
        min_wall: f64,
        reset_first: bool,
    ) -> Result<DesignResult, JsValue> {
        let vals = [
            tx,
            ty,
            tz,
            qx,
            qy,
            qz,
            qw,
            uniform_scale,
            min_occlusal,
            min_wall,
        ];
        if vals.iter().any(|v| !v.is_finite()) {
            return Err(JsValue::from_str("牙冠变换参数包含非法数值"));
        }
        let translation = DVec3::new(tx, ty, tz);
        if translation.length() > 10.0 {
            return Err(JsValue::from_str("平移量超出允许范围（不超过 10 mm）"));
        }
        if !(0.5..=2.0).contains(&uniform_scale) {
            return Err(JsValue::from_str("缩放系数超出允许范围（0.5–2.0）"));
        }
        let qlen = (qx * qx + qy * qy + qz * qz + qw * qw).sqrt();
        if !qlen.is_finite() || qlen < 1e-6 {
            return Err(JsValue::from_str("旋转参数无效：四元数长度为零"));
        }
        let rotation = DQuat::from_xyzw(qx / qlen, qy / qlen, qz / qlen, qw / qlen);
        for (name, v, lo, hi) in [
            ("咬合面最小厚度", min_occlusal, 0.3, 3.0),
            ("轴壁最小厚度", min_wall, 0.3, 3.0),
        ] {
            if v < lo || v > hi {
                return Err(JsValue::from_str(&format!(
                    "{name}超出允许范围（{lo}–{hi} mm）"
                )));
            }
        }
        if self.crown_cache.is_none() {
            return Err(JsValue::from_str("请先生成内表面与牙冠，再进行变换"));
        }

        let build_params = BuildParams {
            min_wall,
            min_occlusal,
            ..self.crown_cache.as_ref().unwrap().build_params
        };
        let (base_placement, placement, template_mesh, template_cervical) = {
            let cache = self.crown_cache.as_ref().unwrap();
            let prev = if reset_first {
                cache.base_placement
            } else {
                cache.placement
            };
            // 以当前就位原点为枢轴：先等比缩放、再旋转、最后平移。
            let pivot = prev.origin;
            let origin = pivot + rotation * (uniform_scale * (prev.origin - pivot)) + translation;
            let placement = CrownPlacement {
                origin,
                occlusal: (rotation * prev.occlusal).normalize_or_zero(),
                mesial: (rotation * prev.mesial).normalize_or_zero(),
                scale: prev.scale * uniform_scale,
            };
            (
                cache.base_placement,
                placement,
                cache.template_mesh.clone(),
                cache.template_cervical.clone(),
            )
        };
        self.assemble_cached(
            template_mesh,
            template_cervical,
            base_placement,
            placement,
            build_params,
            "牙冠变换失败",
        )?;
        self.design_result_from_cache()
    }

    /// 任务 6：调整牙冠解剖形态（DentCraft anatomy 模板的形态参数），从自动就位重新装配。
    ///
    /// * `mesiodistal` / `buccolingual` / `height`：近远中宽、颊舌向宽、牙冠高度倍率（0.5–2.0）；
    /// * `wear`：咬合磨耗（0–1）；`cusp_height`：牙尖高度倍率（0.3–2.0）；
    /// * `min_occlusal` / `min_wall`：重建使用的咬合面 / 轴壁最小厚度（毫米）。
    ///
    /// 形态参数持久化在核心中，之后重新生成（换牙位、改边缘线后再生成）沿用同一形态。
    /// 成功返回重新装配的真实牙冠网格；失败时保持原设计不变。
    #[allow(clippy::too_many_arguments)]
    pub fn shape_crown(
        &mut self,
        mesiodistal: f64,
        buccolingual: f64,
        height: f64,
        wear: f64,
        cusp_height: f64,
        min_occlusal: f64,
        min_wall: f64,
    ) -> Result<DesignResult, JsValue> {
        for (name, v, lo, hi) in [
            ("近远中宽度倍率", mesiodistal, 0.5, 2.0),
            ("颊舌向宽度倍率", buccolingual, 0.5, 2.0),
            ("牙冠高度倍率", height, 0.5, 2.0),
            ("咬合磨耗", wear, 0.0, 1.0),
            ("牙尖高度倍率", cusp_height, 0.3, 2.0),
            ("咬合面最小厚度", min_occlusal, 0.3, 3.0),
            ("轴壁最小厚度", min_wall, 0.3, 3.0),
        ] {
            if !v.is_finite() || v < lo || v > hi {
                return Err(JsValue::from_str(&format!(
                    "{name}超出允许范围（{lo}–{hi}）"
                )));
            }
        }
        let Some(cache) = self.crown_cache.as_ref() else {
            return Err(JsValue::from_str("请先生成内表面与牙冠，再调整牙冠形态"));
        };
        let fdi = cache.fdi;
        let shape = ShapeParams {
            mesiodistal,
            buccolingual,
            height,
            wear,
            cusp_height,
        };
        let build_params = BuildParams {
            min_wall,
            min_occlusal,
            ..self.crown_cache.as_ref().unwrap().build_params
        };
        let mut template = crown(fdi, &shape);
        let (auto, built) = {
            let cache = self.crown_cache.as_ref().unwrap();
            let (mut auto, mut built) = self
                .prescription
                .assemble(
                    fdi,
                    &cache.inner,
                    &template.mesh,
                    &template.cervical,
                    &build_params,
                )
                .map_err(|e| crown_error("牙冠形态调整失败", &e))?;
            self.prescription.fit_with_placement(
                &cache.inner,
                &build_params,
                &mut built,
                Some((fdi, &mut template.mesh, &template.cervical, &mut auto)),
            );
            occlusal::sample_cap(&mut built.mesh, cache.outer_offset);
            (auto, built)
        };
        // 形态生效后再写入缓存（失败时不改变已确认状态）。
        {
            let cache = self.crown_cache.as_mut().unwrap();
            cache.paint.check_rebuild(&cache.built.mesh, &built.mesh)?;
            cache.template_mesh = template.mesh;
            cache.landmarks = template.landmarks;
            cache.template_cervical = template.cervical;
            cache.base_placement = auto;
            cache.placement = auto;
            cache.build_params = build_params;
            cache.outer_offset = cache.inner.mesh.positions.len();
            cache.built = built;
            cache.sculpt = None;
            cache.undo.clear();
            cache.stroke_active = false;
            cache.stroke_entry_open = false;
        }
        self.shape = shape;
        self.design_result_from_cache()
    }

    /// 在牙冠外表面按网格测地距离衰减，沿拖动向量推拉可编辑顶点。
    ///
    /// * `(hit_x, hit_y, hit_z)`：笔刷中心（外表面上的点，模型坐标系，毫米）；
    /// * `(dx, dy, dz)`：本次拖动位移向量（毫米）；
    /// * `radius`：笔刷半径（0.3–6.0 mm）；`strength`：力度（0.05–1.0）。
    ///
    /// 约束：颈缘环带（距边缘线 < 1 mm）不参与形变；每个顶点位移后仍满足
    /// `CrownParams::required_thickness` 厚度要求（不足时沿位移方向回退到极限）；
    /// 若导致任何外冠三角面折叠/翻转则整笔拒绝。成功后返回新的牙冠网格与实测最小厚度。
    #[allow(clippy::too_many_arguments)]
    pub fn sculpt_crown(
        &mut self,
        hit_x: f64,
        hit_y: f64,
        hit_z: f64,
        dx: f64,
        dy: f64,
        dz: f64,
        radius: f64,
        strength: f64,
    ) -> Result<DesignResult, JsValue> {
        self.brush_crown(hit_x, hit_y, hit_z, dx, dy, dz, radius, strength, 0)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn brush_crown(
        &mut self,
        hit_x: f64,
        hit_y: f64,
        hit_z: f64,
        dx: f64,
        dy: f64,
        dz: f64,
        radius: f64,
        strength: f64,
        mode: u8,
    ) -> Result<DesignResult, JsValue> {
        self.apply_brush_crown(hit_x, hit_y, hit_z, dx, dy, dz, radius, strength, mode, &[])?;
        self.design_result_from_cache()
    }

    pub fn warm_sculpt_index(&mut self) {
        if let Some(cache) = self.crown_cache.as_mut() {
            Self::ensure_sculpt_data(cache);
        }
    }

    /// The Worker already owns the topology, lining and margin buffers.
    #[allow(clippy::too_many_arguments)]
    pub fn precision_brush_crown(
        &mut self,
        hit_x: f64,
        hit_y: f64,
        hit_z: f64,
        dx: f64,
        dy: f64,
        dz: f64,
        radius: f64,
        strength: f64,
        mode: u8,
        options: &[f64],
    ) -> Result<SculptUpdate, JsValue> {
        self.apply_brush_crown(
            hit_x, hit_y, hit_z, dx, dy, dz, radius, strength, mode, options,
        )?;
        self.brush_snapshot()
    }

    pub fn brush_snapshot(&self) -> Result<SculptUpdate, JsValue> {
        let cache = self.crown_cache.as_ref().ok_or_else(|| JsValue::from_str("未生成牙冠"))?;
        let data = cache.sculpt.as_ref().ok_or_else(|| JsValue::from_str("没有可提交的笔画"))?;
        let (positions, normals) = data.surface.buffers();
        Ok(SculptUpdate {
            positions,
            normals,
            min_thickness_mm: cache.built.report.min_thickness,
            crown_closed: data.closed,
            crown_triangle_count: cache.built.mesh.triangle_count() as u32,
        })
    }

    /// Send only the changed vertices during a stamp or handle stroke. The full result
    /// is still available at release, including authoritative thickness.
    pub fn brush_delta(&mut self, mode:u8, sample:&[f64]) -> Result<Vec<u32>,JsValue> {
        if !valid_stream_sample(mode, sample)
            || !self.crown_cache.as_ref().is_some_and(|c| c.stroke_active) {
            return Err(JsValue::from_str("雕刻笔画或参数无效"));
        }
        if let Some(data) = self.crown_cache.as_mut().and_then(|c| c.sculpt.as_mut()) {
            data.surface.clear_patch();
        }
        self.apply_brush_crown(sample[0],sample[1],sample[2],sample[3],sample[4],sample[5],
            sample[6],sample[7],mode,&sample[8..])?;
        Ok(self.crown_cache.as_ref().unwrap().sculpt.as_ref().unwrap().surface.patch())
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_brush_crown(
        &mut self,
        hit_x: f64,
        hit_y: f64,
        hit_z: f64,
        dx: f64,
        dy: f64,
        dz: f64,
        radius: f64,
        strength: f64,
        mode: u8,
        options: &[f64],
    ) -> Result<(), JsValue> {
        let profile = brush::Profile::parse(options).map_err(JsValue::from_str)?;
        if mode > 6 {
            return Err(JsValue::from_str("未知雕刻笔刷"));
        }
        if [hit_x, hit_y, hit_z, dx, dy, dz, radius, strength]
            .iter()
            .any(|v| !v.is_finite())
        {
            return Err(JsValue::from_str("雕刻参数包含非法数值"));
        }
        if !(0.3..=6.0).contains(&radius) {
            return Err(JsValue::from_str("笔刷半径超出允许范围（0.3–6.0 mm）"));
        }
        if !(0.05..=1.0).contains(&strength) {
            return Err(JsValue::from_str("笔刷力度超出允许范围（0.05–1.0）"));
        }
        let hit = DVec3::new(hit_x, hit_y, hit_z);
        let delta = DVec3::new(dx, dy, dz);
        if matches!(mode, 0 | 6) && delta.length() > 4.0 {
            return Err(JsValue::from_str("单步雕刻位移过大（不超过 4 mm）"));
        }
        if self.crown_cache.is_none() {
            return Err(JsValue::from_str("请先生成内表面与牙冠，再进行雕刻"));
        }
        Self::ensure_sculpt_data(self.crown_cache.as_mut().unwrap());
        if mode == 0 && !profile.is_arap() && delta.length() < 1e-9 {
            return Ok(());
        }

        // 1) 计算受影响顶点的目标位置（厚度约束在副本上完成，不改动缓存）。
        let moved = {
            let cache = self.crown_cache.as_mut().unwrap();
            let sculpt = cache.sculpt.as_mut().unwrap();
            let offset = cache.outer_offset;
            let axis = cache.inner.axis.normalize_or_zero();
            let axis = if axis.length_squared() < 1e-24 {
                DVec3::Z
            } else {
                axis
            };
            let params = cache.build_params;
            let inner_mesh = &cache.inner.mesh;
            let bvh = &cache.inner_bvh;
            let margin = &cache.inner_margin;
            let mut moved = Vec::new();
            let stamp = brush::Stamp {
                profile,
                hit,
                delta,
                radius,
                strength,
                mode,
            };
            let proposals = sculpt
                .surface
                .propose_edit(&cache.built.mesh, stamp, cache.stroke_active)
                .map_err(|why| JsValue::from_str(&why))?;
            for (v, p, proposed) in proposals {
                let i = v as usize - offset;
                let normal = sculpt.surface.normal(&cache.built.mesh, v);
                if sculpt.surface.margin_band.distance(p, SCULPT_LOCK_DISTANCE_MM) < SCULPT_LOCK_DISTANCE_MM {
                    continue;
                }
                // Clamp the step before testing thickness. Otherwise a single large
                // drag could pass through the lining and land beyond the opposite wall.
                let delta = (proposed - p).clamp_length_max(0.8 * sculpt.vertex_thickness[i]);
                // 目标位置相对要求厚度的余量（>= 0 表示满足厚度要求）。
                let slack = |q: DVec3| -> Option<(f64, f64)> {
                    match bvh.closest_point(inner_mesh, q) {
                        Some(c) => {
                            let required = sculpt.surface.margin_band.required(
                                &params, c.point, normal, axis, margin,
                            );
                            Some((c.distance - required, c.distance))
                        }
                        None => None,
                    }
                };
                let mut target = p + delta;
                let Some((room, mut thickness)) = slack(target) else { continue; };
                if room < 0.0 {
                    if slack(p).is_none_or(|(s, _)| s < 0.) {
                        continue;
                    }
                    // 沿位移方向二分回退，找到仍满足厚度要求的最大比例。
                    let (mut lo, mut hi) = (0.0_f64, 1.0_f64);
                    for _ in 0..10 {
                        let mid = 0.5 * (lo + hi);
                        if let Some((s, d)) = slack(p + delta * mid) && s >= 0.0 {
                            lo = mid;
                            thickness = d;
                        } else {
                            hi = mid;
                        }
                    }
                    if lo <= 1e-3 {
                        continue;
                    }
                    target = p + delta * lo;
                }
                if target.distance(p) < 1e-7 {
                    continue;
                }
                moved.push((i, p, target, thickness));
            }
            moved
        };
        if moved.is_empty() {
            // The preview may already have converged. Do not fabricate a
            // second undo entry or report a lock on an idempotent release.
            if profile.is_release(delta) && self.crown_cache.as_ref().unwrap().stroke_entry_open {
                return Ok(());
            }
            return Err(JsValue::from_str(
                "此处受保护或没有可移动的顶点，请调整位置或半径",
            ));
        }

        // 2) 校验局部三角面和自交，通过后才保留变形。
        // 3) 提交：写入顶点、局部更新空间索引及厚度，并记录撤销快照。
        let cache = self.crown_cache.as_mut().unwrap();
        let offset = cache.outer_offset;
        let global_moves: Vec<_> = moved
            .iter()
            .map(|&(i, old, target, _)| ((offset + i) as u32, old, target))
            .collect();
        cache
            .sculpt
            .as_mut()
            .unwrap()
            .surface
            .apply_checked(&mut cache.built.mesh, &global_moves)
            .map_err(|why| JsValue::from_str(&why))?;
        let undo_entry: Vec<_> = global_moves.iter().map(|&(i, old, _)| (i, old)).collect();
        let sculpt = cache.sculpt.as_mut().unwrap();
        sculpt.redo.clear();
        // Commit the distance already measured at the accepted coordinate,
        // only after fold / intersection checks have succeeded.
        for &(i, _, _, distance) in &moved {
            sculpt.vertex_thickness[i] = distance;
        }
        // Include unchanged vertices, including the first dab after loading
        // a crown whose original report only sampled part of the lining.
        let vertex_min = sculpt.vertex_thickness.iter().copied().fold(f64::INFINITY, f64::min);
        cache.built.report.min_thickness = cache
            .built
            .report
            .min_thickness
            .min(sculpt.base_min_thickness.min(vertex_min));
        if cache.stroke_active {
            if cache.stroke_entry_open {
                // 同一笔的后续分段：只增补首次出现的顶点，保留其最初的旧位置
                let last = cache.undo.last_mut().unwrap();
                brush::merge_undo(last, undo_entry);
            } else {
                cache.undo.push(undo_entry);
                cache.stroke_entry_open = true;
            }
        } else {
            cache.undo.push(undo_entry);
        }
        if cache.undo.len() > SCULPT_HISTORY_LIMIT {
            cache.undo.remove(0);
        }
        Ok(())
    }

    /// 任务 6：开始一笔雕刻（一次拖动）——期间的多段形变合并为一条撤销记录。
    pub fn begin_sculpt_stroke(&mut self) {
        if let Some(cache) = self.crown_cache.as_mut() {
            cache.paint.finish();
            if let Some(data) = cache.sculpt.as_mut() {
                data.surface.end_deformation();
            }
            cache.stroke_active = true;
            cache.stroke_entry_open = false;
        }
    }

    /// 任务 6：结束当前这一笔雕刻。
    pub fn end_sculpt_stroke(&mut self) {
        if let Some(cache) = self.crown_cache.as_mut() {
            cache.paint.finish();
            if let Some(data) = cache.sculpt.as_mut() {
                data.surface.end_deformation();
            }
            cache.stroke_active = false;
            cache.stroke_entry_open = false;
        }
    }

    /// 任务 6：撤销上一步局部雕刻（恢复该笔受影响的顶点位置与厚度）。
    pub fn undo_sculpt(&mut self) -> Result<DesignResult, JsValue> {
        self.swap_sculpt_step(false)
    }

    pub fn can_redo_sculpt(&self) -> bool {
        self.crown_cache.as_ref().and_then(|c| c.sculpt.as_ref())
            .is_some_and(|data| !data.redo.is_empty())
    }

    pub fn redo_sculpt(&mut self) -> Result<DesignResult, JsValue> {
        self.swap_sculpt_step(true)
    }

    fn swap_sculpt_step(&mut self, redo: bool) -> Result<DesignResult, JsValue> {
        if self.crown_cache.is_none() {
            return Err(JsValue::from_str("请先生成内表面与牙冠"));
        }
        Self::ensure_sculpt_data(self.crown_cache.as_mut().unwrap());
        let cache = self.crown_cache.as_mut().unwrap();
        let sculpt = cache.sculpt.as_mut().unwrap();
        let (mut entry, prior_min) = if redo {
            sculpt.redo.pop().ok_or_else(|| JsValue::from_str("没有可重做的笔画"))?
        } else {
            let entry = cache.undo.pop().ok_or_else(|| JsValue::from_str("没有可撤销的雕刻步骤"))?;
            (entry, cache.built.report.min_thickness)
        };
        cache.stroke_active = false;
        cache.stroke_entry_open = false;
        let offset = cache.outer_offset;
        for (gi, old) in &mut entry {
            std::mem::swap(&mut cache.built.mesh.positions[*gi as usize], old);
        }
        let bvh = &cache.inner_bvh;
        let inner_mesh = &cache.inner.mesh;
        sculpt.surface.end_deformation();
        for (gi, _) in &entry {
            let local = *gi as usize - offset;
            if let Some(c) = bvh.closest_point(inner_mesh, cache.built.mesh.positions[*gi as usize])
            {
                sculpt.vertex_thickness[local] = c.distance;
            }
        }
        sculpt
            .surface
            .refit(&cache.built.mesh, entry.iter().map(|x| x.0));
        if redo {
            cache.undo.push(entry);
        } else if cache.undo.is_empty()
            && cache.built.mesh.positions[offset..] == sculpt.base_positions
            && let Some((report, gap)) = sculpt.refit_summary.take()
        {
            // Reverting a prescription transfer also changes the contact
            // report. Position-only redo must not cross this boundary.
            sculpt.redo.clear();
            self.prescription.report = report;
            self.prescription.shadow_gap = gap;
        } else {
            sculpt.redo.push((entry, prior_min));
        }
        let vertex_min = sculpt
            .vertex_thickness
            .iter()
            .copied()
            .fold(f64::INFINITY, f64::min);
        cache.built.report.min_thickness = sculpt.base_min_thickness.min(vertex_min);
        if redo {
            cache.built.report.min_thickness = cache.built.report.min_thickness.min(prior_min);
        }
        self.design_result_from_cache()
    }

    /// 任务 6：重置局部雕刻（恢复到牙冠装配完成时的外表面，清空撤销历史）。
    pub fn reset_sculpt(&mut self) -> Result<DesignResult, JsValue> {
        if self.crown_cache.is_none() {
            return Err(JsValue::from_str("请先生成内表面与牙冠"));
        }
        Self::ensure_sculpt_data(self.crown_cache.as_mut().unwrap());
        let cache = self.crown_cache.as_mut().unwrap();
        let offset = cache.outer_offset;
        let sculpt = cache.sculpt.as_mut().unwrap();
        sculpt.redo.clear();
        if cache.undo.is_empty() && cache.built.mesh.positions[offset..] == sculpt.base_positions {
            return self.design_result_from_cache();
        }
        cache.built.mesh.positions[offset..].copy_from_slice(&sculpt.base_positions);
        cache.built.report.min_thickness = sculpt.base_min_thickness;
        if let Some((report, gap)) = sculpt.refit_summary.take() {
            self.prescription.report = report;
            self.prescription.shadow_gap = gap;
        }
        cache.sculpt = None;
        cache.undo.clear();
        cache.stroke_active = false;
        cache.stroke_entry_open = false;
        self.design_result_from_cache()
    }

    /// 是否还有可撤销的雕刻步骤。
    pub fn can_undo_sculpt(&self) -> bool {
        self.crown_cache
            .as_ref()
            .is_some_and(|c| !c.undo.is_empty())
    }

    /// 导出当前牙冠（内表面 + 外冠 + 颈缘缝合，已水密）为 STL / PLY / OBJ 字节流。
    ///
    /// 导出的是最近一次成功生成 / 变换 / 形态调整 / 雕刻后的真实网格。
    pub fn export_crown(&self, format: &str) -> Result<Vec<u8>, JsValue> {
        let cache = self
            .crown_cache
            .as_ref()
            .ok_or_else(|| JsValue::from_str("请先生成牙冠，再导出"))?;
        crown_quality::check_surface(&cache.built.mesh)?;
        let mut bytes=encode_mesh(&cache.built.mesh, format)?;
        WallPartition::from_inner(&cache.inner.mesh, cache.build_params).write(&mut bytes,format);
        Ok(bytes)
    }
}

// ---------------------------------------------------------------------------
// 任务 8：PLY / OBJ 导入 + 导入牙冠模型的直接编辑（exocad 风格自由调整）
// ---------------------------------------------------------------------------

/// 拓扑未变的生成冠只返回变化的几何和厚度信息。
#[wasm_bindgen]
pub struct SculptUpdate {
    positions: Vec<f32>,
    normals: Vec<f32>,
    pub min_thickness_mm: f64,
    pub crown_closed: bool,
    pub crown_triangle_count: u32,
}

#[wasm_bindgen]
impl SculptUpdate {
    pub fn crown_positions(&self) -> Float32Array {
        Float32Array::from(self.positions.as_slice())
    }
    pub fn crown_normals(&self) -> Float32Array {
        Float32Array::from(self.normals.as_slice())
    }
}

#[wasm_bindgen]
pub struct EditMeshResult {
    positions: Vec<f32>,
    normals: Vec<f32>,
    indices: Vec<u32>,
    bounds: [f64; 6],
    vertex_count: u32,
    triangle_count: u32,
    closed: bool,
    can_undo: bool,
    undo_steps: u32,
}

#[wasm_bindgen]
impl EditMeshResult {
    /// 顶点坐标（扁平 xyz，float32，模型坐标系毫米）。
    pub fn positions(&self) -> Float32Array {
        Float32Array::from(self.positions.as_slice())
    }

    /// 顶点法线（面积加权，float32 扁平 xyz）。
    pub fn normals(&self) -> Float32Array {
        Float32Array::from(self.normals.as_slice())
    }

    /// 三角形索引（拓扑不变，仅首次打开时需要）。
    pub fn indices(&self) -> Uint32Array {
        Uint32Array::from(self.indices.as_slice())
    }

    /// 包围盒：`[min_x, min_y, min_z, max_x, max_y, max_z]`，毫米。
    pub fn bounds(&self) -> Vec<f64> {
        self.bounds.to_vec()
    }

    #[wasm_bindgen(getter)]
    pub fn vertex_count(&self) -> u32 {
        self.vertex_count
    }

    #[wasm_bindgen(getter)]
    pub fn triangle_count(&self) -> u32 {
        self.triangle_count
    }

    /// 网格是否水密封闭。
    #[wasm_bindgen(getter)]
    pub fn closed(&self) -> bool {
        self.closed
    }

    /// 是否还有可撤销的编辑步骤。
    #[wasm_bindgen(getter)]
    pub fn can_undo(&self) -> bool {
        self.can_undo
    }

    /// 当前可撤销的步骤数（每笔雕刻 / 每次变换各算一步）。
    #[wasm_bindgen(getter)]
    pub fn undo_steps(&self) -> u32 {
        self.undo_steps
    }
}

/// 顶点邻接表（平滑笔刷用）。
fn build_vertex_adjacency(mesh: &TriMesh) -> Vec<Vec<u32>> {
    let mut adjacency: Vec<Vec<u32>> = vec![Vec::new(); mesh.positions.len()];
    for tri in &mesh.triangles {
        for k in 0..3 {
            let a = tri[k] as usize;
            let b = tri[(k + 1) % 3];
            let c = tri[(k + 2) % 3];
            adjacency[a].push(b);
            adjacency[a].push(c);
        }
    }
    for list in &mut adjacency {
        list.sort_unstable();
        list.dedup();
    }
    adjacency
}

/// Reference geometry for a generated crown. Standalone imports have no known lining.
#[derive(Clone)]
struct ShellGuard {
    inner: TriMesh,
    bvh: Bvh,
    margin: Vec<DVec3>,
    params: BuildParams,
    axis: DVec3,
}

#[wasm_bindgen]
pub struct CrownEditor {
    original_guard: Option<Box<ShellGuard>>,
    original_offset: usize,
    // A diagonal flip keeps all template, wall and paint vertex IDs intact.
    original_ids: bool,
    partition: Option<WallPartition>,
    shell: Option<ShellGuard>,
    outer_offset: usize,
    mesh: TriMesh,
    /// 导入时的原始网格（重置时恢复拓扑与顶点）。
    original_mesh: Arc<TriMesh>,
    /// 撤销栈：顶点编辑记录坐标快照，拓扑编辑（螺丝通道）记录整网格快照。
    undo: Vec<tools::CrownUndo>,
    redo: Vec<Vec<(u32, DVec3)>>,
    adjacency: Option<Vec<Vec<u32>>>,
    brush_surface: Option<brush::Surface>,
    paint: brush::Mask,
    imported_guard: Option<ShellGuard>,
    anchors: Vec<usize>,
    original_anchors: Vec<usize>,
    closed: bool,
    stroke_active: bool,
    stroke_entry_open: bool,
}

/// 用导入网格创建牙冠编辑器（网格坐标保持原样，毫米）。
#[wasm_bindgen]
pub fn make_crown_editor(mesh: &ImportedMesh) -> Result<CrownEditor, JsValue> {
    if mesh.mesh.is_empty() {
        return Err(JsValue::from_str("模型为空，无法进入牙冠编辑"));
    }
    let original_mesh = Arc::clone(&mesh.mesh);
    let closed = mesh.mesh.is_closed();
    Ok(CrownEditor {
        redo: Vec::new(),
        original_guard: None,
        original_offset: mesh.partition.map_or(0, |p| p.offset),
        original_ids: true,
        partition:mesh.partition,
        shell: None,
        outer_offset: mesh.partition.map_or(0, |p|p.offset),
        mesh: (*mesh.mesh).clone(),
        original_mesh,
        undo: Vec::new(),
        adjacency: None,
        brush_surface: None,
        paint: brush::Mask::default(),
        imported_guard: None,
        anchors: Vec::new(),
        original_anchors: Vec::new(),
        closed,
        stroke_active: false,
        stroke_entry_open: false,
    })
}

#[wasm_bindgen]
impl CrownEditor {
    #[wasm_bindgen(getter)]
    pub fn outer_offset(&self) -> u32 {
        self.outer_offset as u32
    }

    /// 当前编辑结果（顶点、法线、索引、包围盒、撤销状态）。
    pub fn result(&self) -> EditMeshResult {
        self.edit_result(true)
    }

    fn edit_result(&self, with_indices: bool) -> EditMeshResult {
        let (positions, indices, normals) = if let Some(surface) = &self.brush_surface {
            let (positions, normals) = surface.buffers();
            let indices = if with_indices {
                self.mesh.triangles.as_flattened().to_vec()
            } else {
                Vec::new()
            };
            (positions, indices, normals)
        } else {
            mesh_to_buffers(&self.mesh)
        };
        let bounds = self
            .mesh
            .bounds()
            .map(|b| [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z])
            .unwrap_or([0.0; 6]);
        EditMeshResult {
            positions,
            indices,
            normals,
            bounds,
            vertex_count: self.mesh.vertex_count() as u32,
            triangle_count: self.mesh.triangle_count() as u32,
            closed: self.closed,
            can_undo: !self.undo.is_empty(),
            undo_steps: self.undo.len() as u32,
        }
    }

    /// 记录一条撤销记录（超过上限丢弃最早的一条）。
    fn push_undo(&mut self, entry: Vec<(u32, DVec3)>) {
        if entry.is_empty() {
            return;
        }
        self.record_undo(tools::CrownUndo::Verts(entry));
    }

    /// 开始一笔编辑（按下）——同一笔内的多次笔刷调用合并为一条撤销记录。
    pub fn begin_stroke(&mut self) {
        self.paint.finish();
        if let Some(surface) = self.brush_surface.as_mut() {
            surface.end_deformation();
        }
        self.stroke_active = true;
        self.stroke_entry_open = false;
    }

    /// 结束当前这一笔（抬起）。
    pub fn end_stroke(&mut self) {
        self.paint.finish();
        if let Some(surface) = self.brush_surface.as_mut() {
            surface.end_deformation();
        }
        self.stroke_active = false;
        self.stroke_entry_open = false;
    }

    /// 沿牙冠曲面的局部笔刷。若保留艾珀壁面分区，则锁定内壁和颈缘。
    ///
    /// * `(hit_x, hit_y, hit_z)`：笔刷中心（模型坐标系，毫米）；
    /// * `(dx, dy, dz)`：拖动位移向量（拖动模式使用，单步 ≤ 4 mm）；
    /// * `radius`：笔刷半径（0.3–6.0 mm）；`strength`：力度（0.05–1.0）；
    /// * `smooth`：false = 拖动形变；true = 局部 Taubin 双向平滑。
    ///
    /// 若形变导致任何受影响三角面折叠/翻转则整次调用被拒绝（不改变网格）。
    #[allow(clippy::too_many_arguments)]
    pub fn sculpt(
        &mut self,
        hit_x: f64,
        hit_y: f64,
        hit_z: f64,
        dx: f64,
        dy: f64,
        dz: f64,
        radius: f64,
        strength: f64,
        smooth: bool,
    ) -> Result<EditMeshResult, JsValue> {
        self.brush_edit(
            if smooth { 3 } else { 0 },
            hit_x,
            hit_y,
            hit_z,
            dx,
            dy,
            dz,
            radius,
            strength,
            &[],
            true,
        )
    }

    /// Warm the lazy topology and surface index when the sculpt tool opens.
    pub fn warm_sculpt_index(&mut self) {
        self.ensure_brush_surface();
    }

    /// Worker path for both an imported crown and an already edited shell.
    #[allow(clippy::too_many_arguments)]
    pub fn precision_brush(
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
        options: &[f64],
    ) -> Result<EditMeshResult, JsValue> {
        self.brush_edit(mode, x, y, z, dx, dy, dz, radius, strength, options, false)
    }

    #[allow(clippy::too_many_arguments)]
    fn brush_edit(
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
        options: &[f64],
        with_indices: bool,
    ) -> Result<EditMeshResult, JsValue> {
        self.apply_brush_edit(mode, x, y, z, dx, dy, dz, radius, strength, options, with_indices)?;
        Ok(self.edit_result(with_indices))
    }

    pub fn brush_delta(&mut self, mode:u8, sample:&[f64]) -> Result<Vec<u32>,JsValue> {
        if !valid_stream_sample(mode, sample) || !self.stroke_active {
            return Err(JsValue::from_str("雕刻笔画或参数无效"));
        }
        if let Some(surface) = self.brush_surface.as_mut() {
            surface.clear_patch();
        }
        self.apply_brush_edit(mode,sample[0],sample[1],sample[2],sample[3],sample[4],sample[5],
            sample[6],sample[7],&sample[8..],false)?;
        Ok(self.brush_surface.as_ref().unwrap().patch())
    }

    pub fn brush_snapshot(&self) -> EditMeshResult {
        self.edit_result(false)
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_brush_edit(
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
        options: &[f64],
        with_indices: bool,
    ) -> Result<(), JsValue> {
        let profile = brush::Profile::parse(options).map_err(JsValue::from_str)?;
        let hit = DVec3::new(x, y, z);
        let delta = DVec3::new(dx, dy, dz);
        if mode > 6
            || !hit.is_finite()
            || !delta.is_finite()
            || delta.length() > 4.
            || !(0.3..=6.).contains(&radius)
            || !(0.05..=1.).contains(&strength)
        {
            return Err(JsValue::from_str("雕刻参数无效，请检查半径、强度和位移"));
        }
        if self.mesh.is_empty() {
            return Err(JsValue::from_str("牙冠网格为空，无法编辑"));
        }
        if mode == 0 && !profile.is_arap() && delta.length() < 1e-9 {
            return Ok(());
        }
        let mut moved = self.brush_moves(brush::Stamp {
            profile,
            hit,
            delta,
            radius,
            strength,
            mode,
        })?;
        // A rigid handle must not be shortened vertex by vertex. apply_checked
        // tests the same fold criteria and rejects the whole ARAP trial.
        if self.shell.is_some() && !profile.is_arap() {
            tools::limit_deformation(&self.mesh, &mut moved);
        }
        if moved.is_empty() {
            if profile.is_release(delta) && self.stroke_entry_open {
                return Ok(());
            }
            if self.shell.is_some() || !with_indices {
                return Err(JsValue::from_str("此处为受保护区域或没有有效位移"));
            }
            return Ok(());
        }
        self.brush_surface
            .as_mut()
            .unwrap()
            .apply_checked(&mut self.mesh, &moved)
            .map_err(|why| JsValue::from_str(&why))?;
        self.commit_stroke(&moved);
        Ok(())
    }

    fn commit_stroke(&mut self, moved: &[(u32, DVec3, DVec3)]) {
        let entry: Vec<(u32, DVec3)> = moved.iter().map(|&(i, old, _)| (i, old)).collect();
        if self.stroke_active {
            if self.stroke_entry_open {
                if let Some(tools::CrownUndo::Verts(last)) = self.undo.last_mut() {
                    brush::merge_undo(last, entry);
                } else {
                    self.stroke_entry_open = false;
                    self.push_undo(entry);
                    self.stroke_entry_open = true;
                }
            } else {
                self.push_undo(entry);
                self.stroke_entry_open = true;
            }
        } else {
            self.push_undo(entry);
        }
    }

    /// 烘焙一次变换到牙冠顶点：`p' = pivot + t + R(scale · (p − pivot))`。
    ///
    /// * `(pivot_x, pivot_y, pivot_z)`：旋转/缩放枢轴（通常为牙冠包围盒中心）；
    /// * `(tx, ty, tz)`：平移（毫米，≤ 10 mm）；
    /// * `(qx, qy, qz, qw)`：旋转四元数；`scale`：等比缩放（0.5–2.0）。
    ///
    /// 变换是真实的网格坐标变化，会写入一条撤销记录（可撤销 / 重置）。
    #[allow(clippy::too_many_arguments)]
    pub fn transform(
        &mut self,
        pivot_x: f64,
        pivot_y: f64,
        pivot_z: f64,
        tx: f64,
        ty: f64,
        tz: f64,
        qx: f64,
        qy: f64,
        qz: f64,
        qw: f64,
        scale: f64,
    ) -> Result<EditMeshResult, JsValue> {
        if [pivot_x, pivot_y, pivot_z, tx, ty, tz, qx, qy, qz, qw, scale]
            .iter()
            .any(|v| !v.is_finite())
        {
            return Err(JsValue::from_str("牙冠变换参数包含非法数值"));
        }
        let translation = DVec3::new(tx, ty, tz);
        if translation.length() > 10.0 {
            return Err(JsValue::from_str("平移量超出允许范围（不超过 10 mm）"));
        }
        if !(0.5..=2.0).contains(&scale) {
            return Err(JsValue::from_str("缩放系数超出允许范围（0.5–2.0）"));
        }
        let qlen = (qx * qx + qy * qy + qz * qz + qw * qw).sqrt();
        if !qlen.is_finite() || qlen < 1e-6 {
            return Err(JsValue::from_str("旋转参数无效：四元数长度为零"));
        }
        let rotation = DQuat::from_xyzw(qx / qlen, qy / qlen, qz / qlen, qw / qlen);
        let pivot = DVec3::new(pivot_x, pivot_y, pivot_z);
        let old: Vec<(u32, DVec3)> = self
            .mesh
            .positions
            .iter()
            .enumerate()
            .map(|(i, p)| (i as u32, *p))
            .collect();
        for p in &mut self.mesh.positions {
            *p = pivot + translation + rotation * ((*p - pivot) * scale);
        }
        self.brush_surface = None;
        self.imported_guard = None;
        if let Some(g) = self.shell.as_mut() {
            let previous = Box::new(g.clone());
            for p in g.inner.positions.iter_mut().chain(&mut g.margin) {
                *p = pivot + translation + rotation * ((*p - pivot) * scale);
            }
            g.bvh = Bvh::build(&g.inner);
            g.axis = rotation * g.axis;
            self.record_undo(tools::CrownUndo::Pose(old, previous));
        } else {
            self.push_undo(old);
        }
        self.stroke_active = false;
        self.stroke_entry_open = false;
        Ok(self.result())
    }

    /// 撤销上一步编辑（一笔雕刻 / 一次变换 / 一次变形 / 一次螺丝通道）。
    pub fn undo(&mut self) -> Result<EditMeshResult, JsValue> {
        let Some(entry) = self.undo.pop() else {
            return Err(JsValue::from_str("没有可撤销的编辑步骤"));
        };
        self.stroke_active = false;
        self.stroke_entry_open = false;
        self.brush_surface = None;
        self.imported_guard = None;
        if !matches!(&entry, tools::CrownUndo::Verts(_)) {
            self.redo.clear();
        }
        match entry {
            tools::CrownUndo::Pose(list, guard) => {
                self.shell = Some(*guard);
                for (i,p) in list { self.mesh.positions[i as usize] = p; }
            }
            tools::CrownUndo::Verts(mut list) => {
                for (i, old) in &mut list {
                    std::mem::swap(&mut self.mesh.positions[*i as usize], old);
                }
                self.redo.push(list);
            }
            tools::CrownUndo::Edges(faces) => {
                for (i, face) in faces { self.mesh.triangles[i] = face; }
                self.adjacency = None;
            }
            tools::CrownUndo::Mesh(snapshot, offset, anchors, paint, ids) => {
                self.original_ids = ids;
                self.paint = *paint;
                self.anchors = anchors;
                self.outer_offset = offset;
                self.mesh = snapshot;
                self.closed = self.mesh.is_closed();
                self.adjacency = None;
            }
        }
        Ok(self.result())
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    pub fn redo(&mut self) -> Result<EditMeshResult, JsValue> {
        let mut entry = self.redo.pop().ok_or_else(|| JsValue::from_str("没有可重做的笔画"))?;
        self.stroke_active = false;
        self.stroke_entry_open = false;
        self.brush_surface = None;
        self.imported_guard = None;
        for (i, old) in &mut entry {
            std::mem::swap(&mut self.mesh.positions[*i as usize], old);
        }
        self.undo.push(tools::CrownUndo::Verts(entry));
        Ok(self.result())
    }

    /// 重置为导入时的原始网格（清空全部编辑与撤销历史，恢复原始拓扑）。
    pub fn reset(&mut self) -> EditMeshResult {
        if !self.original_ids {
            // A screw cut compacts vertex IDs. Restore the mask on the
            // original indexing when that topology snapshot is available.
            self.paint = self.undo.iter_mut().find_map(|step| match step {
                tools::CrownUndo::Mesh(_, _, _, paint, true) =>
                        Some(std::mem::take(paint.as_mut())),
                _ => None,
            }).unwrap_or_default();
        }
        self.original_ids = true;
        self.mesh = (*self.original_mesh).clone();
        self.anchors.clone_from(&self.original_anchors);
        self.brush_surface = None;
        self.imported_guard = None;
        if let Some(orig) = self.original_guard.as_ref() {
            self.shell = Some((**orig).clone());
        }
        self.outer_offset = self.original_offset;
        self.closed = self.mesh.is_closed();
        self.adjacency = None;
        self.undo.clear();
        self.redo.clear();
        self.stroke_active = false;
        self.stroke_entry_open = false;
        self.result()
    }

    /// 导出当前编辑后的牙冠网格为 STL / PLY / OBJ 字节流。
    pub fn export_mesh(&self, format: &str) -> Result<Vec<u8>, JsValue> {
        crown_quality::check_surface(&self.mesh)?;
        let mut bytes=encode_mesh(&self.mesh, format)?;
        if self.original_ids {
            // Third-party AI crowns preserve their original facet order. Only
            // write the partition header when the lining really is a prefix.
            if let Some(g)=&self.shell && g.inner.vertex_count()==self.outer_offset
                && self.mesh.triangles.starts_with(&g.inner.triangles) {
                WallPartition::from_inner(&g.inner,g.params).write(&mut bytes,format);
            } else if let Some(p)=self.partition {
                p.write(&mut bytes,format);
            }
        }
        Ok(bytes)
    }
}
