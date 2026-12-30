//! Aibo single-crown preparation checks. Keep measurement, search and construction
//! on one surface in original scan coordinates (mm); never transform the scan.
use super::super::parse_points;
use super::{ImportedMesh, MarginTracerHandle};
use dentcraft_design::{
    DesignError, InnerSurfaceParams, Margin, MarginOverhang, UndercutParams, best_insertion_axis,
    best_insertion_axis_with_margin, inner::seating_check, undercut_map,
};
use dentcraft_mesh::TriMesh;
use glam::DVec3;
use js_sys::Float32Array;
use wasm_bindgen::prelude::*;

mod rim_path;

fn failure(e: DesignError) -> JsValue {
    let msg = match e {
        DesignError::InvalidMargin => "边缘线投影无效，请检查重叠、折返、自交或调整就位方向",
        DesignError::PrepFacesAway { .. } => "预备体背向就位轴，请检查方向和扫描面朝向",
        _ => "预备体几何检查失败，请检查边缘线和定位范围",
    };
    JsValue::from_str(&format!("{msg}（{e}）"))
}

fn unit(v: DVec3) -> Result<DVec3, JsValue> {
    v.try_normalize()
        .filter(|d| d.is_finite() && d.length_squared() > 0.99)
        .ok_or_else(|| JsValue::from_str("就位方向无效"))
}

// Same contour strategy as DentCraft's real_scan_margin app example: pair the
// visible stored curve with its dense follow barrier, not a stale proposal loop.
impl MarginTracerHandle {
    pub(in crate::api) fn preparation(
        &self,
        margin: &Margin,
        axis: DVec3,
    ) -> Result<Vec<u32>, JsValue> {
        let centroid = margin.points.iter().copied().sum::<DVec3>() / margin.points.len() as f64;
        let seed = self
            .bvh
            .raycast(&self.mesh, centroid + axis * 50.0, -axis)
            .ok_or_else(|| JsValue::from_str("边缘线中心未命中预备体，请检查局部范围和就位方向"))?;
        let faces = self.tracer.region(margin, seed.point);
        if faces.is_empty() {
            return Err(JsValue::from_str(
                "边缘线没有围成有效预备体，请检查扫描缺口或重新定位",
            ));
        }
        Ok(faces)
    }

    pub(in crate::api) fn stored_curve(&self, curve: &[DVec3]) -> Result<Margin, JsValue> {
        let points = self
            .saved_curve(curve)
            .map_or(curve, |m| m.points.as_slice());
        self.tracer.follow(points).map_err(failure)
    }

    // Apply the original scanInfo alignment guard to every point, including
    // manually edited curves. This is separate from the seating tolerance.
    pub(in crate::api) fn surface_deviation(&self, margin: &Margin) -> Result<f64, JsValue> {
        let mut worst = 0.0_f64;
        for &p in &margin.points {
            let hit = self
                .bvh
                .closest_point(&self.mesh, p)
                .ok_or_else(|| JsValue::from_str("无法测量边缘线到网格的距离"))?;
            if !hit.distance.is_finite() || hit.distance > 0.35 {
                return Err(JsValue::from_str(&format!(
                    "边缘点 ({:.3}, {:.3}, {:.3}) 离牙面 {:.3} mm，超过 0.35 mm 配准限制，请检查模型和边缘线",
                    p.x, p.y, p.z, hit.distance
                )));
            }
            worst = worst.max(hit.distance);
        }
        Ok(worst)
    }
}

/// Surface probes, not a replacement for inner_surface's own clearance checks.
pub(in crate::api) fn check_before_inner(
    mesh: &TriMesh,
    region: &[u32],
    margin: &Margin,
    axis: DVec3,
    params: &InnerSurfaceParams,
) -> Result<(), JsValue> {
    let mut blocked = false;
    let worst = seating_check(mesh, region, &margin.points, axis, params, |_| {
        blocked = true
    })
    .map_err(failure)?;
    if blocked {
        return Err(JsValue::from_str(&format!(
            "就位检查未通过：最大水平悬突 {:.6} mm，方位 {:.1}°，限值 {:.3} mm。请检查标记位置或优化就位道。",
            worst.depth, worst.sector_deg, params.min_undercut_depth
        )));
    }
    Ok(())
}

#[wasm_bindgen]
pub struct AxisUndercutResult {
    depths: Vec<f32>,
    axis: DVec3,
    worst: Option<MarginOverhang>,
    obstructions: Vec<f32>,
    #[wasm_bindgen(readonly)]
    pub ratio: f64,
    #[wasm_bindgen(readonly)]
    pub total_area: f64,
    #[wasm_bindgen(readonly)]
    pub undercut_area: f64,
    #[wasm_bindgen(readonly)]
    pub vertex_count: u32,
    #[wasm_bindgen(readonly)]
    pub region_faces: u32,
    #[wasm_bindgen(readonly)]
    pub region_vertices: u32,
    #[wasm_bindgen(readonly)]
    pub tilt_deg: f64,
    #[wasm_bindgen(readonly)]
    pub margin_limit: f64,
    #[wasm_bindgen(readonly)]
    pub map_limit: f64,
    #[wasm_bindgen(readonly)]
    pub surface_deviation: f64,
}

#[wasm_bindgen]
impl AxisUndercutResult {
    // -1 outside the preparation, zero for visible vertices, otherwise horizontal mm.
    pub fn depths(&self) -> Float32Array {
        Float32Array::from(self.depths.as_slice())
    }
    pub fn axis(&self) -> Vec<f64> {
        self.axis.to_array().to_vec()
    }
    pub fn obstructions(&self) -> Float32Array {
        Float32Array::from(self.obstructions.as_slice())
    }
    pub fn overhang(&self) -> Vec<f64> {
        let Some(m) = self.worst else {
            return Vec::new();
        };
        let mut v = vec![m.depth, m.sector_deg, m.height_above_margin];
        v.extend(m.point.to_array());
        v.extend(m.margin_point.to_array());
        v
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl AxisUndercutResult {
    pub fn native_depths(&self) -> &[f32] {
        &self.depths
    }
    pub fn ratio(&self) -> f64 {
        self.ratio
    }
    pub fn vertex_count(&self) -> u32 {
        self.vertex_count
    }
    pub fn undercut_area(&self) -> f64 {
        self.undercut_area
    }
    pub fn total_area(&self) -> f64 {
        self.total_area
    }
}

fn survey(
    mesh: &TriMesh,
    region: &[u32],
    margin: Option<&Margin>,
    initial: DVec3,
    tilt: f64,
) -> Result<AxisUndercutResult, JsValue> {
    if !(0.0..=45.0).contains(&tilt) {
        return Err(JsValue::from_str("搜索角度应在 0 至 45° 之间"));
    }
    let initial = unit(initial)?;
    let axis = if tilt == 0.0 {
        initial
    } else {
        match margin {
            Some(m) => {
                best_insertion_axis_with_margin(mesh, region, &m.points, Some(initial), tilt)
            }
            None => best_insertion_axis(mesh, region, Some(initial), tilt),
        }
        .map_err(failure)?
        .axis
    };
    let params = InnerSurfaceParams::default();
    let mut obstructions = Vec::new();
    let worst = if let Some(m) = margin {
        Some(
            seating_check(mesh, region, &m.points, axis, &params, |sample| {
                obstructions.extend(sample.point.as_vec3().to_array());
            })
            .map_err(failure)?,
        )
    } else {
        None
    };
    let map = undercut_map(mesh, region, axis).map_err(failure)?;
    let mut depths = vec![-1.0; mesh.vertex_count()];
    for (&i, &d) in map.vertices.iter().zip(&map.horizontal_depths) {
        depths[i as usize] = d as f32;
    }
    let total_area = region
        .iter()
        .map(|&i| mesh.triangle_cross(i as usize).length() * 0.5)
        .sum::<f64>();
    Ok(AxisUndercutResult {
        depths,
        axis,
        worst,
        obstructions,
        ratio: map.undercut_area / total_area,
        total_area,
        undercut_area: map.undercut_area,
        vertex_count: mesh.vertex_count() as u32,
        region_faces: region.len() as u32,
        region_vertices: map.vertices.len() as u32,
        tilt_deg: initial.angle_between(axis).to_degrees(),
        margin_limit: params.min_undercut_depth,
        map_limit: UndercutParams::default().min_undercut_depth,
        surface_deviation: 0.0,
    })
}

#[wasm_bindgen]
impl MarginTracerHandle {
    /// Pass zero tilt to evaluate rather than search. Proposals never modify the saved axis.
    pub fn survey_margin(
        &self,
        points: Vec<f64>,
        ax: f64,
        ay: f64,
        az: f64,
        tilt: f64,
    ) -> Result<AxisUndercutResult, JsValue> {
        let axis = unit(DVec3::new(ax, ay, az))?;
        let curve = parse_points(&points, "边缘线")?;
        let margin = self.stored_curve(&curve)?;
        let deviation = self.surface_deviation(&margin)?;
        let region = self.preparation(&margin, axis)?;
        let mut res = survey(&self.mesh, &region, Some(&margin), axis, tilt)?;
        if tilt > 0.0 {
            let mut selected = self.preparation(&margin, res.axis)?;
            let mut original = region;
            selected.sort_unstable();
            original.sort_unstable();
            if selected != original {
                return Err(JsValue::from_str(
                    "候选方向使预备体选区改变，请检查定位点与边缘线",
                ));
            }
        }
        res.surface_deviation = deviation;
        Ok(res)
    }
}

// Backwards-compatible standalone mesh entry points for the pre-margin tools.
#[wasm_bindgen]
pub fn analyze_axis(
    mesh: &ImportedMesh,
    ax: f64,
    ay: f64,
    az: f64,
) -> Result<AxisUndercutResult, JsValue> {
    let faces: Vec<_> = (0..mesh.mesh.triangle_count() as u32).collect();
    survey(&mesh.mesh, &faces, None, DVec3::new(ax, ay, az), 0.)
}

#[wasm_bindgen]
pub fn optimize_axis(
    mesh: &ImportedMesh,
    ax: f64,
    ay: f64,
    az: f64,
    tilt: f64,
) -> Result<Vec<f64>, JsValue> {
    let faces: Vec<_> = (0..mesh.mesh.triangle_count() as u32).collect();
    let res = survey(&mesh.mesh, &faces, None, DVec3::new(ax, ay, az), tilt)?;
    let mut out = res.axis();
    out.push(res.ratio);
    Ok(out)
}
