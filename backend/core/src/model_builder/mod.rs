//! Independent, millimetre-based print model workspace.
mod base;
mod cavity;
mod ear;
mod labels;
mod preparation;
mod scan;
mod trim;

use dentcraft_mesh::TriMesh;
use glam::{DMat4, DQuat, DVec3, EulerRot};
use serde::Deserialize;
use serde_json::json;
use std::collections::{HashMap, HashSet};
use wasm_bindgen::prelude::*;

#[derive(Deserialize, Clone)]
#[serde(default, deny_unknown_fields)]
pub struct Settings {
    pub automatic: bool,
    pub trim: f64,
    pub profile: [f64; 16],
    pub tilt: [f64; 3],
    pub flip: bool,
    pub height: f64,
    pub thickness: f64,
    pub outset: f64,
    pub plate: bool,
    /// Close the vertical skirt directly on the print plane, without a flange.
    pub flush: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            automatic: true,
            trim: 0.4,
            profile: [0.; 16],
            tilt: [0.; 3],
            flip: false,
            height: 6.,
            thickness: 2.,
            outset: 1.5,
            plate: false,
            flush: false,
        }
    }
}

impl Settings {
    fn skirt_floor(&self) -> f64 {
        if self.flush { 0. } else { self.thickness }
    }

    fn validate(&self) -> Result<(), String> {
        if !(2.0..=30.).contains(&self.height)
            || !(0.5..=self.height - 1.).contains(&self.thickness)
            || !(0.5..=6.).contains(&self.outset)
            || !(0.0..=6.).contains(&self.trim)
            || self.profile.iter().any(|v| !(-6.0..=6.).contains(v))
            || self.tilt.iter().any(|v| !(-180.0..=180.).contains(v))
        {
            return Err("参数越界。底座高度 2–30 mm，台阶厚度需比高度至少小 1 mm".into());
        }
        Ok(())
    }
}

fn audit(m: &TriMesh) -> Result<(), String> {
    let mut positions = HashSet::with_capacity(m.positions.len());
    for &p in &m.positions {
        if !p.is_finite()
            || !positions.insert(p.to_array().map(|x| if x == 0. { 0 } else { x.to_bits() }))
        {
            return Err("STL 精度下坐标无效或顶点重合，请调整裁剪".into());
        }
    }
    drop(positions);
    // Opposite half-edge lookup and a complete circular fan per vertex.
    let mut edges = HashMap::with_capacity(3 * m.triangles.len());
    let mut first = vec![0; m.positions.len()];
    let mut degree = vec![0; m.positions.len()];
    for (i, &t) in m.triangles.iter().enumerate() {
        if m.triangle_cross(i).length_squared() <= 1e-24 {
            return Err(format!("存在退化面 {i}，请调整裁剪"));
        }
        for k in 0..3 {
            let (a, b, c) = (t[k], t[(k + 1) % 3], t[(k + 2) % 3]);
            if edges.insert((a, b), c).is_some() {
                return Err(format!("非流形边或法线不一致，面 {i}"));
            }
            first[a as usize] = b;
            degree[a as usize] += 1;
        }
    }
    let mut visited = vec![false; first.len()];
    let mut queue = vec![0];
    visited[0] = true;
    while let Some(i) = queue.pop() {
        let start = first[i];
        let mut b = start;
        for j in 0..degree[i] {
            if !visited[b as usize] {
                visited[b as usize] = true;
                queue.push(b as usize)
            }
            b = *edges
                .get(&(i as u32, b))
                .ok_or("存在未闭合边，请调整裁剪边界")?;
            if b == start && j + 1 != degree[i] {
                return Err(format!("非流形顶点 {i}"));
            }
        }
        if b != start || degree[i] == 0 {
            return Err("未形成闭合实体".into());
        }
    }
    if visited.contains(&false) {
        return Err("模型包含多个独立实体，请调整裁剪".into());
    }
    drop(edges);
    if m.signed_volume() <= 0. {
        return Err("模型体积或方向异常".into());
    }
    if let Some([a, b]) = crate::intersections::first_intersection(m) {
        return Err(format!("网格自交，面 {a} 与 {b}，请调整方向或裁剪边界"));
    }
    Ok(())
}

#[wasm_bindgen]
pub struct ModelBuilder {
    source: TriMesh,
    /// Brush vertices in the registered source frame, before trimming.
    edited: Vec<DVec3>,
    /// Inverse of the fixed PCA/occlusal registration applied when loading.
    frame_to_scan: DMat4,
    pre_repair: Vec<(usize, DVec3)>,
    labels: Option<labels::DentalField>,
    field: trim::Field,
    has_opening: bool,
    possible_bridge: bool,
    band_limit: Option<f64>,
    result: Option<TriMesh>,
    info: String,
    contour: Vec<DVec3>,
    markers: Vec<DVec3>,
    scan_faces: usize,
}

impl ModelBuilder {
    fn read_scan(data: &[u8], kind: &str) -> Result<TriMesh, String> {
        match kind {
            "ply" => dentcraft_io::read_ply(data),
            "obj" => dentcraft_io::read_obj(data),
            "stl" => dentcraft_io::read_stl(data),
            _ => Err("请选择 STL、PLY 或 OBJ 文件".into()),
        }
    }

    pub fn load(data: &[u8], kind: &str) -> Result<Self, String> {
        Self::from_scan(Self::read_scan(data, kind)?, Vec::new())
    }

    fn from_scan(mut m: TriMesh, edited: Vec<DVec3>) -> Result<Self, String> {
        let original = m.triangles.len();
        scan::clean(&mut m)?;
        Self::from_clean(m, edited, original)
    }

    fn from_clean(mut m: TriMesh, mut edited: Vec<DVec3>, original: usize) -> Result<Self, String> {
        let removed = original - m.triangles.len();
        let scan::Rim {
            outer: rim,
            patched,
            openings,
        } = scan::rim(&mut m, true)?;
        let pre_repair = scan::fix_folds(&mut m)?;
        let repair = pre_repair.len();
        if rim.is_empty() && m.signed_volume() < 0. {
            m.flip_orientation()
        }
        let (q, votes) = scan::frame(&m, &rim)?;
        let center = m.bounds().unwrap().center();
        for p in m.positions.iter_mut().chain(&mut edited) {
            *p = q * (*p - center)
        }
        let field = trim::Field::new(&m, &rim);
        let band_limit = if votes >= 8 && !rim.is_empty() {
            field.band_limit(&openings)
        } else {
            None
        };
        let has_opening = !openings.is_empty();
        if has_opening && band_limit.is_none() {
            return Err("口扫缺口靠近牙列或远离外缘，无法安全补洞，请补扫缺失区域".into());
        }
        let contour: Vec<_> = rim.iter().map(|&i| m.positions[i as usize]).collect();
        let possible_bridge =
            band_limit.is_some() && !has_opening && base::possible_bridge(&contour);
        let markers = field
            .handles
            .iter()
            .map(|&i| m.positions[i as usize])
            .collect();
        let scan_faces = m.triangles.len();
        let frame_to_scan = DMat4::from_rotation_translation(q.inverse(), center);
        let info = json!({
            "sourceToScan":frame_to_scan.to_cols_array(),
            "removed":removed, "patched":patched, "repaired":repair,
            "votes":votes, "closed":rim.is_empty(), "original":original,"peripheralOpening":has_opening,
            "peripheralCount":openings.len()
        })
        .to_string();
        Ok(Self {
            source: m,
            edited,
            frame_to_scan,
            pre_repair,
            labels: None,
            field,
            has_opening,
            possible_bridge,
            band_limit,
            result: None,
            info,
            contour,
            markers,
            scan_faces,
        })
    }

    pub fn build(&mut self, cfg: &Settings) -> Result<String, String> {
        self.result = None;
        cfg.validate()?;
        // Automatic labelled builds operate on the registered, complete
        // arch. Never replace a manual contour or bed adjustment silently.
        if self.labels.is_some()
            && cfg.automatic
            && !cfg.flip
            && !self.has_opening
            && !self.field.handles.is_empty()
            && (cfg.trim - Settings::default().trim).abs() < 1e-9
            && cfg.profile.iter().all(|&x| x == 0.)
        {
            for mode in [
                labels::Guided::Rim(0.4),
                labels::Guided::Rim(0.35),
                labels::Guided::Arch,
            ] {
                if let Ok(report) = self.try_build(cfg, None, false, Some(mode)) {
                    return Ok(report);
                }
            }
        }
        if self.has_opening {
            if !cfg.automatic {
                return Err("外缘有未封闭缺口，请启用自动裁剪或重新补扫".into());
            }
            return self.build_band(cfg);
        }
        // A broad palatal sheet can yield a valid closed slab before the
        // existing guarded gingival cut ever runs. Only adopt that cut if
        // it actually opens the arch. Manual profiles remain authoritative.
        if cfg.flush
            && !cfg.plate
            && cfg.automatic
            && self.possible_bridge
            && cfg.profile.iter().all(|&p| p == 0.)
            && let Ok(arch) = self.try_build(cfg, Some(trim::BAND_DEPTH), true, None)
        {
            return Ok(arch);
        }
        match self.try_build(cfg, None, false, None) {
            Err(reason) if cfg.automatic && self.band_limit.is_some() => self
                .build_band(cfg)
                .map_err(|other| format!("{reason}。牙龈分层裁剪也未通过检查（{other}）")),
            result => result,
        }
    }

    fn build_band(&mut self, cfg: &Settings) -> Result<String, String> {
        let limit = self.band_limit.ok_or("无法确定安全的分层裁剪范围")?;
        // Keep the normal result stable. A deep scan can lose too much
        // area at the first plane. Retry with more gingiva retained, always
        // from the original mesh and with the same full manufacturing audit.
        let mut result = self.try_build(cfg, Some(trim::BAND_DEPTH), false, None);
        if result.is_err() && limit - trim::BAND_DEPTH >= 0.2 {
            for fraction in [0.5, 1.0] {
                let depth = trim::BAND_DEPTH + fraction * (limit - trim::BAND_DEPTH);
                result = self.try_build(cfg, Some(depth), false, None);
                if result.is_ok() {
                    break;
                }
            }
        }
        result
    }

    fn try_build(
        &mut self,
        cfg: &Settings,
        band_depth: Option<f64>,
        require_arch: bool,
        guided: Option<labels::Guided>,
    ) -> Result<String, String> {
        let band = band_depth.is_some();
        let [x, y, z] = cfg.tilt.map(f64::to_radians);
        let q = DQuat::from_euler(
            EulerRot::ZYX,
            z,
            y,
            x + if cfg.flip { std::f64::consts::PI } else { 0. },
        );
        let mut rotated = self.source.clone();
        for p in &mut rotated.positions {
            *p = q * *p
        }
        let mut relief = vec![0.; rotated.positions.len()];
        for pass in 0..=6 {
            let mut m = rotated.clone();
            if let (Some(labels), Some(mode)) = (&self.labels, guided) {
                labels.clip(self, &mut m, mode)?;
            } else {
                self.field.cut(&mut m, cfg, &relief, band_depth)?;
            }
            let scan::Rim {
                outer: mut rim,
                patched,
                ..
            } = scan::rim(&mut m, false)?;
            if rim.len() < 3 {
                return Err("没有找到可缝合的边界，请调整裁剪量".into());
            }
            preparation::verify_retained(&m, &self.edited, q)?;
            let trimmed_high = if let Some(labels) = &self.labels {
                labels.verify(&rotated, &m, &self.field.gingiva)?
            } else {
                0
            };
            let retained = if band || matches!(guided, Some(labels::Guided::Rim(_))) {
                // Component cleanup must not consume even a small island
                // from the protected occlusal envelope. Check before f32
                // conversion, while unchanged vertices are still bit-exact.
                let mut high: HashSet<_> = rotated
                    .positions
                    .iter()
                    .zip(&self.field.gingiva)
                    .filter(|&(_, &weight)| weight == 0.)
                    .map(|(p, _)| p.to_array().map(f64::to_bits))
                    .collect();
                for p in &m.positions {
                    high.remove(&p.to_array().map(f64::to_bits));
                }
                if !high.is_empty() {
                    return Err("分层裁剪会移除受保护的高位牙面，请复核扫描边缘或手动修边".into());
                }
                let fraction = m.surface_area() / self.source.surface_area();
                if fraction < 0.55 {
                    return Err("分层裁剪会移除过多扫描表面，请检查模型方向或重新修边".into());
                }
                Some(fraction)
            } else if guided.is_some() {
                let fraction = m.surface_area() / self.source.surface_area();
                if fraction < 0.55 {
                    return Err("分牙裁剪损失过多扫描面积".into());
                }
                Some(fraction)
            } else {
                None
            };
            let shift = DVec3::Z * (cfg.height - m.bounds().unwrap().min.z);
            for p in &mut m.positions {
                *p = (*p + shift).as_vec3().as_dvec3()
            }
            let area: f64 = rim
                .iter()
                .enumerate()
                .map(|(i, &a)| {
                    m.positions[a as usize]
                        .cross(m.positions[rim[(i + 1) % rim.len()] as usize])
                        .z
                })
                .sum();
            if area < 0. {
                m.flip_orientation();
                rim.reverse()
            }
            let scan_faces = m.triangles.len();
            let points: Vec<_> = rim.iter().map(|&v| m.positions[v as usize]).collect();
            let vertex_count = m.positions.len();
            // Index smoothing spans very different physical distances on
            // sparse and dense scans. If it folds the wall, first try the
            // same, unmodified rim with a short shoulder or direct skirt.
            // The latter also avoids inverted bridges at curled edges.
            let mut conflicts = Vec::new();
            let mut failure = None;
            let mut sidewall = None;
            if let Some(mode) = guided {
                let profile = match mode {
                    labels::Guided::Rim(_) => ear::attempt(&mut m, &rim, cfg)?,
                    labels::Guided::Arch => labels::flank(&mut m, &rim, &points, cfg)?,
                };
                sidewall = Some(("guided", profile));
            }
            for style in ["standard", "short", "vertical"] {
                if sidewall.is_some() {
                    break;
                }
                // A steep palatal wall may fold the smoothed shoulder. In
                // flush mode a direct projection keeps the exact manual
                // boundary. It still passes the same collision and mesh
                // audits. Never run a local relief cut in manual mode.
                if style != "standard" && !cfg.automatic && !(cfg.flush && style == "vertical") {
                    continue;
                }
                if style == "short" && points.len() < 64 {
                    continue;
                }
                m.positions.truncate(vertex_count);
                m.triangles.truncate(scan_faces);
                let join_pts;
                let (join, wall) = if style == "vertical" {
                    (rim.as_slice(), points.as_slice())
                } else {
                    let shoulder = base::shoulder(&points, band, style == "short");
                    join_pts = base::ring(&mut m, &shoulder);
                    base::stitch(&mut m, &rim, &join_pts);
                    (&join_pts[..], &m.positions[vertex_count..])
                };
                let wall_end = m.triangles.len();
                let floor: Vec<_> = wall
                    .iter()
                    .map(|p| p.truncate().extend(cfg.skirt_floor()))
                    .collect();
                let skirt = base::ring(&mut m, &floor);
                base::stitch(&mut m, join, &skirt);
                let pairs = crossings(&m, scan_faces);
                m.positions.truncate(skirt[0] as usize);
                m.triangles.truncate(wall_end);
                if !pairs.is_empty() {
                    // Use the original style's collision sites for the next
                    // local trim. Never combine unrelated candidate walls.
                    if conflicts.is_empty() || (band && style == "short") {
                        conflicts = pairs;
                    }
                    continue;
                }
                match base::finish(&mut m, join, cfg) {
                    Ok(profile) => {
                        sidewall = Some((style, profile));
                        break;
                    }
                    Err(reason) => {
                        failure.get_or_insert(reason);
                    }
                }
            }
            let Some((sidewall, base_profile)) = sidewall else {
                if let Some(reason) = failure {
                    return Err(reason);
                }
                if !cfg.automatic || pass == 6 || self.field.handles.is_empty() {
                    return Err("侧壁会与口扫或自身相交，请调整方向、局部裁剪或启用自动修边".into());
                }
                let mut sites: Vec<DVec3> = vec![];
                for face in conflicts.into_iter().flatten().filter(|&f| f >= scan_faces) {
                    let pos = points[((face - scan_faces) / 2) % points.len()] - shift;
                    if sites.iter().all(|p| p.distance(pos) > 0.5) {
                        sites.push(pos)
                    }
                }
                for (i, p) in rotated.positions.iter().enumerate() {
                    let d = sites
                        .iter()
                        .map(|s| p.distance_squared(*s))
                        .fold(f64::INFINITY, f64::min);
                    relief[i] += 0.22 * (1. - d / 9.).max(0.).powi(2);
                }
                continue;
            };
            if require_arch && base_profile != "arch" {
                return Err("分层后仍无法确认马蹄形开口".into());
            }
            self.scan_faces = scan_faces;
            self.markers = self
                .field
                .handles
                .iter()
                .map(|&id| {
                    let p = q * self.source.positions[id as usize] + shift;
                    *points
                        .iter()
                        .min_by(|a, b| a.distance_squared(p).total_cmp(&b.distance_squared(p)))
                        .unwrap()
                })
                .collect();
            self.contour = points;
            let adjustment = relief
                .iter()
                .zip(&self.field.gingiva)
                .map(|(r, w)| r.min(6. - cfg.trim) * w)
                .fold(0., f64::max);
            // The STL remains flat at z = 0. Recover intraoral coordinates for
            // the assembled case by undoing this build's placement first.
            // Column-major order is shared with THREE.Matrix4.fromArray.
            let to_scan = self.frame_to_scan
                * DMat4::from_rotation_translation(q.inverse(), q.inverse() * -shift);
            let mut report = json!({
                "toScan":to_scan.to_cols_array(),
                "size":m.bounds().unwrap().size().to_array(), "volume":m.signed_volume(),
                "faces":m.triangles.len(), "scanFaces":self.scan_faces, "patched":patched,
                "boundary":rim.len(), "adjustment":adjustment,
                "bandDepth":band_depth, "retained":retained, "sidewall":sidewall, "baseProfile":base_profile
            });
            if let Some(labels) = &self.labels {
                report["labeledTeeth"] = json!(labels.teeth);
                report["labeledPoints"] = json!(labels.count);
                report["unmatchedPoints"] = json!(0);
                report["trimmedHighPoints"] = json!(trimmed_high);
                if let Some(mode) = guided {
                    report["gingivalBand"] = json!(mode.width());
                }
            }
            self.result = Some(m);
            return Ok(report.to_string());
        }
        Err("未找到可封闭的裁剪线".into())
    }
    pub fn mesh(&self) -> Option<&TriMesh> {
        self.result.as_ref()
    }
}

fn xyz(points: &[DVec3]) -> Vec<f32> {
    points.iter().flat_map(|p| p.as_vec3().to_array()).collect()
}
pub(super) fn crossings(m: &TriMesh, start: usize) -> Vec<[usize; 2]> {
    use crate::intersections::{bounds, collision, overlaps};
    let tree = dentcraft_mesh::Bvh::build(m);
    let mut pairs = vec![];
    for i in start..m.triangles.len() {
        let a = m.triangle(i);
        let region = bounds(a);
        tree.visit_aabb(&region, |j| {
            let j = j as usize;
            if j >= i {
                return false;
            }
            let b = m.triangle(j);
            if overlaps(region, bounds(b)) && collision(a, b) {
                pairs.push([j, i]);
            }
            false
        });
        if pairs.len() > 500 {
            break;
        }
    }
    pairs
}

#[wasm_bindgen]
impl ModelBuilder {
    #[wasm_bindgen(constructor)]
    pub fn new(data: &[u8], kind: &str) -> Result<ModelBuilder, JsValue> {
        Self::load(data, kind).map_err(|s| JsValue::from_str(&s))
    }

    /// Multi-loop scans also require registration to distinguish a peripheral
    /// opening from a defect near the occlusal surface. Never cap it in preflight.
    /// Bounds stay in scan space so the UI can identify both jaws even on error.
    pub fn preflight(data: &[u8], kind: &str) -> String {
        let mut mesh = match Self::read_scan(data, kind) {
            Ok(mesh) => mesh,
            Err(issue) => return json!({ "issue": issue }).to_string(),
        };
        let bounds = mesh
            .bounds()
            .map(|b| [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z]);
        let original = mesh.triangles.len();
        let check = scan::clean(&mut mesh).and_then(|_| {
            if mesh.boundary_loops().len() > 1 {
                Self::from_clean(mesh, vec![], original).map(|builder| builder.has_opening)
            } else {
                Ok(false)
            }
        });
        json!({ "bounds": bounds, "peripheralOpening": matches!(check, Ok(true)),
            "issue": check.err() })
        .to_string()
    }

    pub fn generate(&mut self, options: &str) -> Result<String, JsValue> {
        self.result = None;
        let cfg = serde_json::from_str(options).map_err(|e| JsValue::from_str(&e.to_string()))?;
        self.build(&cfg).map_err(|s| JsValue::from_str(&s))
    }
    pub fn details(&self) -> String {
        self.info.clone()
    }
    pub fn positions(&self) -> Vec<f32> {
        xyz(&self.result.as_ref().unwrap_or(&self.source).positions)
    }
    pub fn indices(&self) -> Vec<u32> {
        self.result
            .as_ref()
            .unwrap_or(&self.source)
            .triangles
            .iter()
            .flatten()
            .copied()
            .collect()
    }
    pub fn boundary(&self) -> Vec<f32> {
        xyz(&self.contour)
    }
    pub fn handles(&self) -> Vec<f32> {
        xyz(&self.markers)
    }
    pub fn stl(&self) -> Result<Vec<u8>, JsValue> {
        self.mesh()
            .map(dentcraft_io::write_stl_binary)
            .ok_or_else(|| JsValue::from_str("请先完成实体质量检查"))
    }
}
