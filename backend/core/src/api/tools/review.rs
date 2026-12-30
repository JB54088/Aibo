//! Measurements and reversible edits on the current (possibly sculpted) crown.
use super::super::{CrownBuildCache, brush::Walk};
use super::{
    Bvh, CrownEditor, EditMeshResult, MarginTracerHandle, TriMesh, check_no_fold, limit_deformation,
};
use glam::DVec3;
use wasm_bindgen::prelude::*;

mod dynamic;

// A normal ray must *exit* material. An entry through a nearby fold on the
// source side is not the opposite wall. Never impose a minimum wall as a filter.
pub(super) fn wall_exit(
    mesh: &TriMesh,
    bvh: &Bvh,
    neighbors: &[u32],
    i: usize,
    n: DVec3,
    orientation: f64,
) -> Option<f64> {
    let dir = -orientation * n.try_normalize()?;
    let p = mesh.positions[i];
    let eps = 1e-7;
    let mut start = eps;
    for _ in 0..12 {
        let hit = bvh.raycast(mesh, p + dir * start, dir)?;
        let face = hit.triangle as usize;
        let dot = mesh.triangle_cross(face).try_normalize()?.dot(dir) * orientation;
        let d = start + hit.t;
        if !d.is_finite() || d < start || dot.abs() < 1e-6 {
            return None;
        }
        if dot > 0. && !mesh.triangles[face].contains(&(i as u32)) {
            // A ray grazing a fold may exit through a neighbouring face and
            // immediately re-enter through its edge mate. Without a partition
            // we cannot identify an opposite wall here. Report missing coverage
            // instead of skipping ahead to a more distant (thicker) surface.
            // There is no lower distance cutoff: a single thin exit is valid.
            let local = |tri: &[u32; 3]| tri.iter().any(|v| neighbors.contains(v));
            let first = &mesh.triangles[face];
            if local(first)
                && let Some(next) = bvh.raycast(mesh, p + dir * (d + eps), dir)
            {
                let j = next.triangle as usize;
                let second = &mesh.triangles[j];
                if local(second)
                    && second.iter().filter(|v| first.contains(v)).count() == 2
                    && mesh.triangle_cross(j).dot(dir) * orientation < 0.
                {
                    return None;
                }
            }
            return Some(d);
        }
        // Only step through a local re-entry. Don't jump a cavity in a broken scan.
        if d > 0.05 {
            return None;
        }
        start = d + eps;
    }
    None
}

#[cfg(test)]
mod wall_tests {
    use super::*;

    // Two facets of a local crease, joined along (1, 2). The ray from
    // vertex 0 towards +Z crosses both. Removing the second leaves a single
    // real exit, which must be returned even at less than 0.01 mm.
    #[test]
    fn local_reentry_is_unknown_but_a_thin_single_exit_is_measured() {
        let p = vec![
            DVec3::ZERO,
            DVec3::new(-1., -1., 0.007),
            DVec3::new(1., -1., 0.007),
            DVec3::new(0., 1., 0.009),
            DVec3::new(0., 1., 0.011),
            DVec3::new(0., -1., 0.),
        ];
        let mut mesh = TriMesh::new(p, vec![[0, 5, 1], [1, 2, 3], [2, 1, 4]]);
        let measure = |m: &TriMesh| {
            let adj = m.vertex_adjacency();
            wall_exit(m, &Bvh::build(m), adj.neighbors(0), 0, -DVec3::Z, 1.)
        };
        assert_eq!(measure(&mesh), None);
        mesh.triangles.pop();
        assert!((measure(&mesh).unwrap() - 0.008).abs() < 1e-10);
    }
}

struct Feature {
    name: String,
    index: usize,
    axial: bool,
}

// The cervical trim can change vertex numbers. Map from DentCraft's actual
// fitted template frame, never from unscaled library coordinates or global Z.
fn features(cache: &CrownBuildCache) -> Vec<Feature> {
    let marks = &cache.landmarks;
    let mut ids = Vec::new();
    for cusp in &marks.cusps {
        ids.push((cusp.name.as_str(), cusp.vertex, true));
    }
    if let Some(i) = marks.central_fossa {
        ids.push(("fossa", i, true));
    }
    if let Some(i) = marks.incisal_mesial {
        ids.push(("incisal_mesial", i, true));
    }
    if let Some(i) = marks.incisal_distal {
        ids.push(("incisal_distal", i, true));
    }
    ids.extend([
        ("mesial_contact", marks.mesial_contact, false),
        ("distal_contact", marks.distal_contact, false),
        ("facial_contour", marks.facial_contour, false),
        ("lingual_contour", marks.lingual_contour, false),
    ]);
    let pose = cache.placement;
    let z = pose.occlusal.normalize();
    let y = z.cross(pose.mesial).normalize();
    let x = y.cross(z);
    let template = &cache.template_mesh.positions;
    let center = cache
        .template_cervical
        .iter()
        .map(|&i| template[i as usize])
        .sum::<DVec3>()
        / cache.template_cervical.len() as f64;
    let outer = &cache.built.mesh.positions[cache.outer_offset..];
    ids.into_iter()
        .filter_map(|(name, v, axial)| {
            let q = (*template.get(v as usize)? - center) * pose.scale;
            let target = pose.origin + q.x * x + q.y * y + q.z * z;
            let (j, _) = outer.iter().enumerate().min_by(|(_, a), (_, b)| {
                a.distance_squared(target)
                    .total_cmp(&b.distance_squared(target))
            })?;
            Some(Feature {
                name: name.to_string(),
                index: cache.outer_offset + j,
                axial,
            })
        })
        .collect()
}

pub(in super::super) fn anatomical_vertices(cache: &CrownBuildCache) -> Vec<usize> {
    features(cache).into_iter().map(|f| f.index).collect()
}

#[wasm_bindgen]
impl MarginTracerHandle {
    pub fn anatomical_features(&self) -> String {
        self.crown_cache
            .as_ref()
            .map(|cache| {
                features(cache)
                    .into_iter()
                    .map(|f| format!("{}|{}|{}", f.name, f.index, u8::from(f.axial)))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default()
    }
}

impl CrownEditor {
    fn compatible<'a>(
        &self,
        tracer: &'a MarginTracerHandle,
    ) -> Result<&'a CrownBuildCache, JsValue> {
        tracer
            .crown_cache
            .as_ref()
            .filter(|_| self.matches_template(tracer))
            .ok_or_else(|| {
                JsValue::from_str("牙冠拓扑已变，无法安全映射模板，请先撤销通道或重新生成")
            })
    }
}

#[wasm_bindgen]
impl CrownEditor {
    pub fn matches_template(&self, tracer: &MarginTracerHandle) -> bool {
        tracer.crown_cache.as_ref().is_some_and(|c| {
            self.shell.is_some()
                && self.outer_offset == c.outer_offset
                && self.mesh.positions.len() == c.built.mesh.positions.len()
                && self.original_ids
                && self.original_mesh.triangles == c.built.mesh.triangles
        })
    }

    pub fn edit_feature(
        &mut self,
        tracer: &MarginTracerHandle,
        index: usize,
        radius: f64,
        amount: f64,
    ) -> Result<EditMeshResult, JsValue> {
        if !(0.5..=5.).contains(&radius) || !(0.001..=0.5).contains(&amount.abs()) {
            return Err(JsValue::from_str("解剖编辑范围或位移无效"));
        }
        let cache = self.compatible(tracer)?;
        let marks = features(cache);
        let f = marks
            .get(index)
            .ok_or_else(|| JsValue::from_str("未找到此解剖标志"))?;
        let seed = f.index;
        let neighbors: Vec<_> = marks
            .iter()
            .filter(|m| m.index != seed)
            .map(|m| m.index)
            .collect();
        let adjacency = self.mesh.vertex_adjacency();
        let distances = |seeds: &[usize], radius| {
            let mut walk = Walk::new(self.mesh.vertex_count());
            walk.run(
                &self.mesh,
                &adjacency,
                seeds.iter().map(|&s| (s, 0.)),
                radius,
                |i| i >= self.outer_offset,
            );
            walk.distance
        };
        let d = distances(&[seed], radius);
        let competing = distances(&neighbors, radius * 2.);
        let direction = if f.axial {
            cache.placement.occlusal.normalize()
        } else {
            self.mesh.vertex_normals()[seed]
        };
        let mut moved = Vec::new();
        for (i, &dist) in d.iter().enumerate() {
            if dist >= radius || dist >= competing[i] {
                continue;
            }
            let t = (1. - dist / radius).min(1. - dist / competing[i]);
            let p = self.mesh.positions[i];
            moved.push((
                i as u32,
                p,
                p + direction * (amount * t * t * (3. - 2. * t)),
            ));
        }
        self.constrain_shell(&mut moved);
        limit_deformation(&self.mesh, &mut moved);
        if !moved.iter().any(|&(i, _, _)| i as usize == seed) {
            return Err(JsValue::from_str(
                "标志点受到遮罩、边缘或壁厚保护，请检查保护区或减小调整量",
            ));
        }
        check_no_fold(&self.mesh, &moved)?;
        Ok(self.apply_vertex_moves(&moved))
    }

    /// Retain the local ramp rather than testing the intentionally thin rim
    /// against a single global threshold. Data order matches outer vertices.
    pub fn required_walls(&self) -> Vec<f32> {
        let reconstructed = self.imported_shell();
        let Some(g) = self.shell.as_ref().or(reconstructed.as_ref()) else {
            return Vec::new();
        };
        let normals = self.mesh.vertex_normals();
        (self.outer_offset..self.mesh.positions.len())
            .map(|i| {
                g.bvh
                    .closest_point(&g.inner, self.mesh.positions[i])
                    .map_or(f32::NAN, |hit| {
                        g.params
                            .required_thickness(hit.point, normals[i], g.axis, &g.margin)
                            as f32
                    })
            })
            .collect()
    }

    // Open local flanks have their own coverage-aware query. Never pass those
    // surfaces to the closed-fragment distance map or whole-tooth adaptation.
    pub fn contact_samples(&self, tracer: &MarginTracerHandle, slot: usize) -> Vec<f32> {
        if self.shell.is_none() || slot > 2 {
            return vec![];
        }
        if slot < 2 && tracer.prescription.local {
            if self
                .shell
                .as_ref()
                .zip(tracer.crown_cache.as_ref())
                .is_none_or(|(shell, cache)| shell.inner.positions != cache.inner.mesh.positions)
            {
                return vec![];
            }
            return tracer
                .prescription
                .local_samples(&self.mesh, self.outer_offset, slot);
        }
        let Some(scan) = &tracer.prescription.scans[slot] else {
            return vec![];
        };
        let Some(bvh) = tracer.prescription.scan_bvh(slot) else {
            return vec![];
        };
        let ids: Vec<_> = (self.outer_offset as u32..self.mesh.positions.len() as u32).collect();
        let values = dentcraft_design::signed_distance_map(&self.mesh, &ids, scan, bvh);
        if values.iter().any(|v| !v.is_finite()) {
            return vec![];
        }
        let mut min = values.iter().copied().fold(f64::INFINITY, f64::min);
        // Refine only faces whose distances can improve the minimum (1-Lipschitz
        // bound for a consistently oriented closed neighbour).
        for tri in &self.mesh.triangles {
            if tri.iter().any(|&v| (v as usize) < self.outer_offset) {
                continue;
            }
            let p = tri.map(|v| self.mesh.positions[v as usize]);
            let edge = (0..3)
                .map(|i| p[i].distance(p[(i + 1) % 3]))
                .fold(0., f64::max);
            if tri
                .iter()
                .any(|&v| values[v as usize - self.outer_offset] - edge > min)
            {
                continue;
            }
            let mut probe = |q: DVec3| {
                if let Some(h) = bvh.closest_point(scan, q) {
                    let sign = if (q - h.point).dot(scan.triangle_cross(h.triangle as usize)) < 0. {
                        -1.
                    } else {
                        1.
                    };
                    min = min.min(sign * h.distance);
                }
            };
            for w in dentcraft_design::crown::face_samples(p) {
                if !w.contains(&1.) {
                    probe(p[0] * w[0] + p[1] * w[1] + p[2] * w[2]);
                }
            }
        }
        std::iter::once(min)
            .chain(values)
            .map(|d| d as f32)
            .collect()
    }

    pub fn adapt_current(
        &mut self,
        tracer: &MarginTracerHandle,
        proximal: f64,
        occlusal: f64,
    ) -> Result<EditMeshResult, JsValue> {
        let c = self.compatible(tracer)?;
        let rx = &tracer.prescription;
        let [m, d, _] = &rx.scans;
        if rx.local
            || (m.is_none() && d.is_none())
            || !(-0.5..=1.).contains(&proximal)
            || !(-0.5..=2.).contains(&occlusal)
        {
            return Err(JsValue::from_str("需要可识别的邻牙和有效的接触参数"));
        }
        // Use the edited mesh, not a regenerated template. DentCraft checks
        // intersections, the cervical loop, thickness and orientation on the copy.
        let mut trial = c.built.clone();
        trial.mesh = self.mesh.clone();
        let settings = dentcraft_design::AdaptParams {
            proximal_contact: proximal,
            occlusal_clearance: occlusal,
            max_move: 0.35,
            ..rx.contacts
        };
        let baseline = rx
            .adapt(&mut trial, &c.inner, &c.build_params, &settings, false)
            .map_err(|e| JsValue::from_str(&format!("接触适配未应用，保留原冠。{e}")))?;
        if let Some((next, _, _)) = rx.occlusal_candidate(
            &trial,
            &self.mesh,
            &c.inner,
            &c.build_params,
            &settings,
            baseline,
        ) {
            trial = next;
        }
        let mut moved: Vec<_> = self
            .mesh
            .positions
            .iter()
            .zip(&trial.mesh.positions)
            .enumerate()
            .filter(|(_, (p, q))| p != q)
            .map(|(i, (&p, &q))| (i as u32, p, q))
            .collect();
        if self.paint.has_protection() {
            // Partial contact moves still require wall and fold checks.
            self.constrain_shell(&mut moved);
        }
        if moved.is_empty() {
            return Err(JsValue::from_str(
                "当前接触无需调整或已达到壁厚限制，网格未变",
            ));
        }
        if moved
            .iter()
            .any(|&(i, _, _)| (i as usize) < self.outer_offset)
        {
            return Err(JsValue::from_str("适配影响内壁，已取消"));
        }
        check_no_fold(&self.mesh, &moved)?;
        if self.paint.has_protection() {
            // A weighted mask can introduce a steeper transition than the
            // original candidate. Recheck the actual result without moving it.
            trial.mesh.positions.clone_from(&self.mesh.positions);
            for &(id, _, point) in &moved {
                trial.mesh.positions[id as usize] = point;
            }
            let verify = dentcraft_design::AdaptParams {
                max_move: 0.,
                ..settings
            };
            rx.adapt(&mut trial, &c.inner, &c.build_params, &verify, false)
                .map_err(|e| {
                    JsValue::from_str(&format!("保护区过渡未通过几何复核，保留原冠。{e}"))
                })?;
        }
        Ok(self.apply_vertex_moves(&moved))
    }
}
