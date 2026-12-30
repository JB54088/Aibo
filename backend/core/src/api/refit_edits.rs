//! Rebase committed exterior edits on a freshly fitted prescription. Keep the
//! original cache intact until geometry, fit and contact checks all succeed.
use super::*;

#[wasm_bindgen]
impl MarginTracerHandle {
    #[allow(clippy::too_many_arguments)]
    pub fn refit_sculpt(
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
        self.refit(
            None,
            margin_points,
            tooth_code,
            cement_gap,
            seal_width,
            min_occlusal,
            min_wall,
            grid_step,
            fitted,
        )
    }

    /// The editor is borrowed. A rejected refit leaves it usable, including undo.
    #[allow(clippy::too_many_arguments)]
    pub fn refit_edited(
        &mut self,
        editor: &CrownEditor,
        margin_points: Vec<f64>,
        tooth_code: u8,
        cement_gap: f64,
        seal_width: f64,
        min_occlusal: f64,
        min_wall: f64,
        grid_step: f64,
        fitted: Option<Vec<f64>>,
    ) -> Result<DesignResult, JsValue> {
        self.refit(
            Some(editor),
            margin_points,
            tooth_code,
            cement_gap,
            seal_width,
            min_occlusal,
            min_wall,
            grid_step,
            fitted,
        )
    }
}

impl MarginTracerHandle {
    fn check_refit(
        &self,
        editor: Option<&CrownEditor>,
        curve: &[DVec3],
        tooth: u8,
    ) -> Result<(), &'static str> {
        let cache = self
            .crown_cache
            .as_ref()
            .ok_or("原牙冠已失效，无法迁移编辑")?;
        if cache.fdi.code() != tooth
            || self.saved_curve(curve).is_none()
            || !cache
                .inner
                .axis
                .abs_diff_eq(DVec3::from_array(self.axis).normalize_or_zero(), 1e-10)
        {
            return Err("牙位、边缘线或就位方向已改变，无法安全迁移编辑");
        }
        if cache.stroke_active || editor.is_some_and(|ed| ed.stroke_active) {
            return Err("请先结束当前笔刷操作");
        }
        if let Some(ed) = editor {
            let original = &cache.built.mesh;
            if !ed.matches_template(self)
                || ed.mesh.triangles != original.triangles
                || ed.original_mesh.positions != original.positions
                || ed.mesh.positions[..cache.outer_offset]
                    != original.positions[..cache.outer_offset]
            {
                return Err("外冠拓扑、原始牙冠或内表面已变化，无法迁移。请先撤销通道或重网格操作");
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn refit(
        &mut self,
        editor: Option<&CrownEditor>,
        margin_points: Vec<f64>,
        tooth_code: u8,
        cement_gap: f64,
        seal_width: f64,
        min_occlusal: f64,
        min_wall: f64,
        grid_step: f64,
        fitted: Option<Vec<f64>>,
    ) -> Result<DesignResult, JsValue> {
        let next = self
            .pending_prescription
            .take()
            .ok_or_else(|| JsValue::from_str("请先设置新的单冠参数"))?;
        let curve = parse_points(&margin_points, "边缘线")?;
        self.check_refit(editor, &curve, tooth_code)
            .map_err(JsValue::from_str)?;
        self.refit_transaction(next, |tracer, old, margin| {
            let manual = placement_array(&old.placement) != placement_array(&old.base_placement);
            let generated = tracer.generate(
                margin_points,
                tooth_code,
                cement_gap,
                seal_width,
                min_occlusal,
                min_wall,
                grid_step,
                fitted,
                manual.then_some(old),
            )?;
            if tracer.saved_curve(&margin.points).is_none() {
                return Err(JsValue::from_str("新参数要求重新调整边缘线，已保留原设计"));
            }
            let changed = tracer
                .transfer_exterior(old, editor)
                .map_err(|e| JsValue::from_str(&format!("无法保留编辑，已恢复原设计。{e}")))?;
            if changed {
                tracer.design_result_from_cache()
            } else {
                Ok(generated)
            }
        })
    }

    // Move rather than clone the potentially large BVHs, paint and undo stack.
    // Called after check_refit, so both the cache and margin are known present.
    fn refit_transaction<T, E>(
        &mut self,
        next: Prescription,
        apply: impl FnOnce(&mut Self, &CrownBuildCache, &Margin) -> Result<T, E>,
    ) -> Result<T, E> {
        let cache = self.crown_cache.take().unwrap();
        let margin = self.margin.as_ref().unwrap().clone();
        let previous = std::mem::replace(&mut self.prescription, next);
        let result = apply(self, &cache, &margin);
        if result.is_err() {
            self.prescription = previous;
            self.margin = Some(margin);
            self.crown_cache = Some(cache);
        }
        result
    }

    fn transfer_exterior(
        &mut self,
        old: &CrownBuildCache,
        editor: Option<&CrownEditor>,
    ) -> Result<bool, String> {
        let (mesh, paint) =
            editor.map_or((&old.built.mesh, &old.paint), |ed| (&ed.mesh, &ed.paint));
        let edited = &mesh.positions[old.outer_offset..];
        // A fitted editor may have been opened after ordinary sculpt strokes.
        // Both layers are already present in its final coordinates. Subtract
        // the original fitted shell once, never the editor's import snapshot.
        let base = old
            .sculpt
            .as_ref()
            .map_or(&old.built.mesh.positions[old.outer_offset..], |s| {
                s.base_positions.as_slice()
            });
        if edited == base && !paint.has_protection() {
            return Ok(false);
        }
        let candidate = self.crown_cache.as_ref().unwrap();
        let offset = candidate.outer_offset;
        if candidate.built.mesh.vertex_count() - offset != edited.len()
            || !exterior_faces(old).eq(exterior_faces(candidate))
        {
            return Err("重建改变了外冠三角网格，无法一一映射雕刻和保护区".into());
        }
        if paint.has_protection() {
            // User paint is independent of the morphological constraints and
            // must not attenuate an already committed displacement a second time.
            let mut weights = vec![0.; candidate.built.mesh.vertex_count()];
            for (i, w) in weights[offset..].iter_mut().enumerate() {
                *w = paint.weight(old.outer_offset + i) as f32;
            }
            self.set_sculpt_mask(&weights)
                .map_err(|_| "无法映射牙冠保护区")?;
        }
        if edited == base {
            return Ok(false);
        }
        let cache = self.crown_cache.as_mut().unwrap();
        if cache.built.mesh.triangles.iter().any(|face| {
            face.iter().any(|&v| (v as usize) < offset)
                && face.iter().any(|&v| {
                    (v as usize)
                        .checked_sub(offset)
                        .is_some_and(|i| base[i] != edited[i])
                })
        }) {
            return Err("雕刻将移动新的颈缘缝合顶点".into());
        }
        Self::ensure_sculpt_data(cache);
        let before = self
            .prescription
            .shadow_measurement(&cache.built.mesh, offset);
        let sculpt = cache.sculpt.as_mut().unwrap();
        let mut moves = Vec::new();
        for (i, (&from, &to)) in base.iter().zip(edited).enumerate() {
            if from == to {
                continue;
            }
            let index = offset + i;
            let p = sculpt.base_positions[i];
            let q = if p == from { to } else { p + (to - from) };
            if !q.is_finite()
                || point_polyline_distance(p, &cache.inner_margin) <= SCULPT_LOCK_DISTANCE_MM
                || point_polyline_distance(q, &cache.inner_margin) <= SCULPT_LOCK_DISTANCE_MM
            {
                return Err(format!("顶点 {index} 的位移无效或已进入颈缘保护带"));
            }
            let step = q - p;
            let length = step.length();
            // A sequence of sculpt strokes can exceed the wall thickness.
            // Reject crossings even if the final point is outside again.
            if length >= sculpt.vertex_thickness[i]
                && cache
                    .inner_bvh
                    .raycast(&cache.inner.mesh, p, step / length)
                    .is_some_and(|hit| hit.t <= length)
            {
                return Err(format!("顶点 {index} 的迁移路径穿过内表面"));
            }
            moves.push((index as u32, p, q));
        }
        let mesh = &mut cache.built.mesh;
        sculpt.surface.apply_checked(mesh, &moves)?;
        for &(v, _, q) in &moves {
            let hit = cache
                .inner_bvh
                .closest_point(&cache.inner.mesh, q)
                .ok_or("无法验证迁移后的材料厚度")?;
            let required = cache.build_params.required_thickness(
                hit.point,
                sculpt.surface.normal(mesh, v),
                cache.inner.axis,
                &cache.inner_margin,
            );
            if hit.distance < required {
                return Err(format!(
                    "顶点 {v} 迁移后壁厚 {:.4} mm，小于要求的 {required:.4} mm",
                    hit.distance
                ));
            }
            sculpt.vertex_thickness[v as usize - offset] = hit.distance;
        }
        let previous = (
            self.prescription.report.clone(),
            self.prescription.shadow_gap,
        );
        // Recheck the *final* mesh at zero displacement, including face samples,
        // intaglio thickness, winding and the prescription's contact targets.
        self.prescription.recheck_contacts(cache)?;
        let after = self
            .prescription
            .shadow_measurement(&cache.built.mesh, offset);
        if before
            .into_iter()
            .zip(after)
            .any(|(gap, result)| match result {
                Some(value) => value < gap.unwrap_or(0.).min(0.),
                None => gap.is_some(),
            })
        {
            return Err("迁移后的牙冠加重邻牙倒凹干涉或失去有效覆盖".into());
        }
        cache.sculpt.as_mut().unwrap().refit_summary = Some(previous);
        cache
            .undo
            .push(moves.into_iter().map(|(v, p, _)| (v, p)).collect());
        Ok(true)
    }
}

// Interior sampling and cervical stitches may change with grid step or
// cement gap. Match ordered, oriented exterior triangles in local indices.
fn exterior_faces(cache: &CrownBuildCache) -> impl Iterator<Item = [u32; 3]> + '_ {
    let offset = cache.outer_offset as u32;
    cache
        .built
        .mesh
        .triangles
        .iter()
        .filter(move |t| t.iter().all(|&v| v >= offset))
        .map(move |t| t.map(|v| v - offset))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn demo() -> (MarginTracerHandle, Vec<f64>) {
        let arch = open_mesh(&demo_jaw(16, true).unwrap(), "ply").unwrap();
        let prep = arch.extract_component(6).unwrap();
        let mut tracer = make_margin_tracer(&prep).unwrap();
        let seed = prep.extreme_vertex(0., 0., -1.);
        let margin = tracer
            .propose_margin(seed[0], seed[1], seed[2], 0., 0., -1.)
            .unwrap()
            .native_points()
            .to_vec();
        tracer
            .set_profile(0.02, 0.2, 0.2, 60., -0.04, 0.34)
            .unwrap();
        tracer
            .design_crown(margin.clone(), 16, 0.06, 1., 0.5, 0.5, 0.08)
            .unwrap();
        (tracer, margin)
    }

    fn tip(tracer: &MarginTracerHandle) -> (usize, DVec3) {
        let c = tracer.crown_cache.as_ref().unwrap();
        c.built
            .mesh
            .positions
            .iter()
            .copied()
            .enumerate()
            .skip(c.outer_offset)
            .min_by(|(_, a), (_, b)| a.z.total_cmp(&b.z))
            .unwrap()
    }

    #[test]
    fn combines_brush_and_editor_across_changed_lining_and_undoes_as_one() {
        let (mut tracer, margin) = demo();
        let (v, p) = tip(&tracer);
        tracer
            .sculpt_crown(p.x, p.y, p.z, 0., 0., -0.02, 1.4, 0.5)
            .unwrap();
        let mut ed = tracer.fitted_editor().unwrap();
        let q = ed.mesh.positions[v];
        assert_ne!(q, p);
        ed.sculpt(q.x, q.y, q.z, 0., 0., -0.01, 1.4, 0.5, false)
            .unwrap();
        assert_ne!(ed.mesh.positions[v], q);
        let mut mask = ed.sculpt_mask();
        mask[v] = 0.75;
        ed.set_sculpt_mask(&mask).unwrap();
        let local = v - ed.outer_offset;
        let expected = ed.mesh.positions[v] - p;
        let curve = parse_points(&margin, "test").unwrap();
        tracer.check_refit(Some(&ed), &curve, 16).unwrap();
        tracer
            .set_profile(0.02, 0.2, 0.2, 60., -0.04, 0.34)
            .unwrap();
        tracer
            .refit_edited(&ed, margin, 16, 0.07, 1., 0.5, 0.5, 0.09, None)
            .unwrap();
        let cache = tracer.crown_cache.as_ref().unwrap();
        let offset = cache.outer_offset;
        assert_ne!(offset, ed.outer_offset);
        let mesh = &cache.built.mesh;
        assert!(mesh.is_closed() && mesh.is_consistently_oriented());
        assert_eq!(&mesh.positions[..offset], &cache.inner.mesh.positions);
        let fresh = cache.sculpt.as_ref().unwrap().base_positions.clone();
        assert!((mesh.positions[offset + local] - fresh[local]).abs_diff_eq(expected, 1e-12));
        let rebased = tracer.sculpt_mask().unwrap();
        assert!(rebased[..offset].iter().all(|&w| w == 0.));
        assert_eq!(&rebased[offset..], &mask[ed.outer_offset..]);
        let exported = open_mesh(&tracer.export_crown("stl").unwrap(), "stl").unwrap();
        assert!(exported.mesh.is_closed());
        assert!(
            exported
                .mesh
                .positions
                .contains(&mesh.positions[offset + local].as_vec3().as_dvec3())
        );
        tracer.undo_sculpt().unwrap();
        assert!(!tracer.can_undo_sculpt());
        assert_eq!(tracer.sculpt_mask().unwrap(), rebased);
        assert_eq!(
            &tracer.crown_cache.as_ref().unwrap().built.mesh.positions[offset..],
            &fresh
        );
    }

    #[test]
    fn preserves_manual_pose_and_ordinary_stroke_without_double_application() {
        let (mut tracer, margin) = demo();
        let auto = tracer.crown_cache.as_ref().unwrap().base_placement;
        let transformed = tracer
            .transform_crown(0.01, 0., 0., 0., 0., 0., 1., 1., 0.5, 0.5, false)
            .unwrap();
        assert_ne!(transformed.placement, placement_array(&auto));
        let (v, p) = tip(&tracer);
        tracer
            .sculpt_crown(p.x, p.y, p.z, 0., 0., -0.02, 1.4, 0.5)
            .unwrap();
        let edited = tracer.export_crown("stl").unwrap();
        let mut mask = tracer.sculpt_mask().unwrap();
        mask[v] = 1.;
        tracer.set_sculpt_mask(&mask).unwrap();
        let curve = margin.iter().map(|&v| v as f32 as f64).collect();
        tracer
            .set_profile(0.02, 0.2, 0.2, 60., -0.04, 0.35)
            .unwrap();
        let replay = tracer
            .refit_sculpt(curve, 16, 0.06, 1., 0.5, 0.5, 0.08, None)
            .unwrap();
        assert_eq!(tracer.prescription.contacts.occlusal_clearance, 0.35);
        assert_eq!(replay.placement, transformed.placement);
        assert_eq!(
            placement_array(&tracer.crown_cache.as_ref().unwrap().base_placement),
            placement_array(&auto)
        );
        assert_eq!(tracer.sculpt_mask().unwrap(), mask);
        assert_eq!(tracer.export_crown("stl").unwrap(), edited);
        assert_eq!(
            tracer.reset_sculpt().unwrap().crown_positions,
            transformed.crown_positions
        );
        assert!(!tracer.can_undo_sculpt());
    }

    #[test]
    fn rejects_stale_topology_and_rolls_back_a_crossing_without_consuming_undo() {
        let (mut tracer, margin) = demo();
        let (v, p) = tip(&tracer);
        tracer
            .sculpt_crown(p.x, p.y, p.z, 0., 0., -0.02, 1.4, 0.5)
            .unwrap();
        let mut ed = tracer.fitted_editor().unwrap();
        let curve = parse_points(&margin, "test").unwrap();
        assert!(tracer.check_refit(Some(&ed), &curve, 26).is_err());
        assert!(tracer.check_refit(Some(&ed), &curve[1..], 16).is_err());
        ed.mesh.triangles[0].swap(1, 2);
        assert!(tracer.check_refit(Some(&ed), &curve, 16).is_err());
        ed.mesh.triangles[0].swap(1, 2);
        ed.mesh.positions[0].x += 0.1;
        assert!(tracer.check_refit(Some(&ed), &curve, 16).is_err());
        ed.mesh.positions[0] = ed.original_mesh.positions[0];
        let original = tracer.export_crown("stl").unwrap();
        let old_report = tracer.contact_report();
        let c = tracer.crown_cache.as_ref().unwrap();
        let closest = c.inner_bvh.closest_point(&c.inner.mesh, p).unwrap().point;
        ed.mesh.positions[v] = closest + (closest - p) * 0.1;
        tracer
            .set_profile(0.02, 0.2, 0.2, 60., -0.02, 0.36)
            .unwrap();
        let next = tracer.pending_prescription.take().unwrap();
        let result = tracer.refit_transaction(next, |tracer, old, _| {
            tracer
                .generate(margin, 16, 0.06, 1., 0.5, 0.5, 0.08, None, None)
                .unwrap();
            tracer.transfer_exterior(old, Some(&ed))
        });
        assert!(result.is_err());
        assert_eq!(tracer.prescription.contacts.occlusal_clearance, 0.34);
        assert_eq!(tracer.contact_report(), old_report);
        assert_eq!(tracer.export_crown("stl").unwrap(), original);
        assert!(tracer.can_undo_sculpt());
        tracer.undo_sculpt().unwrap();
        assert_eq!(
            tracer.crown_cache.as_ref().unwrap().built.mesh.positions[v],
            p
        );
    }
}
