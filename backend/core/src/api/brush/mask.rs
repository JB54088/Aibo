//! Per-vertex paint is part of the crown, not the disposable BVH cache.
//! Values are protection (0 = free, 1 = locked). The brush uses the
//! complementary mobility multiplied by the permanent clinical guards.
use super::{DVec3, Profile, Stamp, Surface, TriMesh, facing, smooth};
use crate::api::{CrownEditor, MarginTracerHandle, SCULPT_HISTORY_LIMIT};
use std::collections::{HashMap, VecDeque};
use wasm_bindgen::prelude::*;

#[derive(Clone, Default)]
pub(in crate::api) struct Mask {
    // Lazily allocated. No per-vertex user data for an unpainted crown.
    weights: Vec<f32>,
    // Store only the first value touched per vertex per stroke.
    pending: HashMap<u32, f32>,
    undo: VecDeque<Vec<(u32, f32)>>,
}

impl Mask {
    pub(in crate::api) fn weight(&self, i: usize) -> f64 {
        self.weights.get(i).copied().unwrap_or_default() as f64
    }

    pub(in crate::api) fn has_protection(&self) -> bool {
        self.weights.iter().any(|&w| w > 0.)
    }

    pub(in crate::api) fn limit_moves(&self, moves: &mut Vec<(u32, DVec3, DVec3)>) {
        if self.weights.is_empty() {
            return;
        }
        moves.retain_mut(|(i, p, q)| {
            let w = self.weight(*i as usize);
            if w > 0. {
                *q = *p + (*q - *p) * (1. - w);
            }
            p.distance(*q) > 1e-7
        });
    }

    pub(in crate::api) fn finish(&mut self) {
        if self.pending.is_empty() {
            return;
        }
        let entry: Vec<_> = self
            .pending
            .drain()
            .filter(|&(i, old)| self.weights[i as usize] != old)
            .collect();
        if !entry.is_empty() {
            self.undo.push_back(entry);
            // Bound history by both number of strokes and memory. Inverting
            // a 500k-face mesh may touch every exterior vertex in one step.
            let mut retained: usize = self.undo.iter().map(Vec::len).sum();
            while self.undo.len() > SCULPT_HISTORY_LIMIT
                || (self.undo.len() > 1 && retained > 2_000_000)
            {
                retained -= self.undo.pop_front().unwrap().len();
            }
        }
    }

    // Cutting a screw channel compacts surviving vertex IDs. Retain the
    // old state with the topology undo record, remap only surviving paint.
    pub(in crate::api) fn compact(&mut self, map: &[u32], count: usize) -> Self {
        self.finish();
        let old = std::mem::take(self);
        if !old.weights.is_empty() {
            self.weights.resize(count, 0.);
            for (&new, &weight) in map.iter().zip(&old.weights) {
                if new != u32::MAX {
                    self.weights[new as usize] = weight;
                }
            }
        }
        old
    }

    pub(in crate::api) fn check_rebuild(
        &mut self,
        before: &TriMesh,
        after: &TriMesh,
    ) -> Result<(), JsValue> {
        if before.vertex_count() != after.vertex_count() || before.triangles != after.triangles {
            if self.has_protection() {
                return Err(JsValue::from_str(
                    "重建将改变牙冠拓扑，无法可靠保留保护区。请先清空遮罩再重试",
                ));
            }
            // Discard incompatible indices even if only an undo entry remains.
            *self = Self::default();
        }
        Ok(())
    }

    fn snapshot(&self, count: usize) -> Vec<f32> {
        if self.weights.is_empty() {
            vec![0.; count]
        } else {
            self.weights.clone()
        }
    }

    fn replace(&mut self, surface: &mut Surface, values: &[f32]) -> Result<(), &'static str> {
        if !values.is_empty()
            && (values.len() != surface.mask.len()
                || !values.iter().all(|w| (0.0..=1.0).contains(w)))
        {
            return Err("牙冠遮罩与网格不匹配或包含非法权重");
        }
        *self = Self {
            weights: values.to_vec(),
            ..Self::default()
        };
        surface.refresh_paint(self);
        Ok(())
    }
}

impl Surface {
    pub(in crate::api) fn with_paint(mut self, state: &Mask) -> Self {
        if !state.weights.is_empty() {
            self.refresh_paint(state);
        }
        self
    }

    fn refresh_paint(&mut self, state: &Mask) {
        self.end_deformation();
        for (i, dst) in self.mask.iter_mut().enumerate() {
            *dst = self.base_mask[i] * (1. - state.weight(i));
        }
    }
}

struct Target<'a> {
    mesh: &'a TriMesh,
    surface: &'a mut Surface,
    state: &'a mut Mask,
    active: bool,
}

impl Target<'_> {
    fn snapshot(&self) -> Vec<f32> {
        self.state.snapshot(self.mesh.vertex_count())
    }

    fn write(&mut self, i: usize, value: f32) {
        let old = self.state.weight(i) as f32;
        if old == value {
            return;
        }
        if self.state.weights.is_empty() {
            self.state.weights.resize(self.mesh.vertex_count(), 0.);
        }
        self.state.pending.entry(i as u32).or_insert(old);
        self.state.weights[i] = value;
        self.surface.mask[i] = self.surface.base_mask[i] * (1. - value as f64);
    }

    fn paint(
        &mut self,
        erase: bool,
        hit: DVec3,
        radius: f64,
        strength: f64,
        options: &[f64],
    ) -> Result<Vec<f32>, &'static str> {
        let profile = Profile::parse(options)?;
        if !hit.is_finite()
            || !(0.3..=6.).contains(&radius)
            || !(0.05..=1.).contains(&strength)
            || profile.is_arap()
        {
            return Err("遮罩笔刷的命中、半径或强度无效");
        }
        let stamp = Stamp {
            profile,
            hit,
            radius,
            strength,
            mode: 0,
            delta: DVec3::ZERO,
        };
        let Some((_, axis)) = self.surface.select_region(self.mesh, &stamp, true) else {
            return Ok(self.snapshot());
        };
        // A small plateau makes 100% protection achievable even when the
        // exact ray hits between vertices. Preserve the smooth outer taper.
        self.surface.end_deformation();
        for j in 0..self.surface.walk.reached.len() {
            let i = self.surface.walk.reached[j];
            let t = self.surface.walk.distance[i] / radius;
            let coverage = profile.weight(((t - 0.18) / 0.82).max(0.))
                * smooth(2. * facing(&self.surface.normals, i, axis));
            let amount = strength * coverage;
            if amount <= 1e-7 {
                continue;
            }
            let w = self.state.weight(i);
            let next = if erase { w - amount } else { w + amount };
            self.write(i, next.clamp(0., 1.) as f32);
        }
        if !self.active {
            self.state.finish();
        }
        Ok(self.snapshot())
    }

    fn global(&mut self, op: Operation) -> Result<Vec<f32>, &'static str> {
        self.state.finish();
        self.surface.end_deformation();
        if matches!(op, Operation::Undo) {
            let entry = self.state.undo.pop_back().ok_or("没有可撤销的遮罩步骤")?;
            for (id, w) in entry {
                let i = id as usize;
                self.state.weights[i] = w;
                self.surface.mask[i] = self.surface.base_mask[i] * (1. - w as f64);
            }
            return Ok(self.snapshot());
        }
        // Jacobi update reads the same pre-operation values at every vertex.
        let prior = matches!(op, Operation::Soften).then(|| self.snapshot());
        for i in 0..self.mesh.vertex_count() {
            if self.surface.base_mask[i] == 0. && !matches!(op, Operation::Clear) {
                continue;
            }
            let next = match op {
                Operation::Clear => 0.,
                Operation::Invert => 1. - self.state.weight(i) as f32,
                Operation::Soften => {
                    let old = prior.as_ref().unwrap();
                    let mut sum = 0.;
                    let mut mass = 0.;
                    let axis = glam::Vec3::from_slice(&self.surface.normals[3 * i..]).as_dvec3();
                    for &v in self.surface.adjacency.neighbors(i as u32) {
                        let j = v as usize;
                        if self.surface.base_mask[j] <= 0. {
                            continue;
                        }
                        let d = self.mesh.positions[i].distance(self.mesh.positions[j]);
                        let w = facing(&self.surface.normals, j, axis).max(0.) / d.max(1e-6);
                        sum += w * old[j] as f64;
                        mass += w;
                    }
                    if mass <= 0. {
                        continue;
                    }
                    (0.5 * (old[i] as f64 + sum / mass)).clamp(0., 1.) as f32
                }
                Operation::Undo => unreachable!(),
            };
            self.write(i, next);
        }
        self.state.finish();
        Ok(self.snapshot())
    }
}

enum Operation {
    Clear,
    Invert,
    Soften,
    Undo,
}

impl CrownEditor {
    fn paint_target(&mut self) -> Result<Target<'_>, JsValue> {
        self.ensure_brush_surface();
        Ok(Target {
            mesh: &self.mesh,
            surface: self.brush_surface.as_mut().unwrap(),
            state: &mut self.paint,
            active: self.stroke_active,
        })
    }
}

impl MarginTracerHandle {
    fn paint_target(&mut self) -> Result<Target<'_>, JsValue> {
        let cache = self
            .crown_cache
            .as_mut()
            .ok_or_else(|| JsValue::from_str("请先生成牙冠再编辑遮罩"))?;
        Self::ensure_sculpt_data(cache);
        Ok(Target {
            mesh: &cache.built.mesh,
            surface: &mut cache.sculpt.as_mut().unwrap().surface,
            state: &mut cache.paint,
            active: cache.stroke_active,
        })
    }
}

#[wasm_bindgen]
impl CrownEditor {
    pub fn sculpt_mask(&self) -> Vec<f32> {
        self.paint.snapshot(self.mesh.vertex_count())
    }
}

#[wasm_bindgen]
impl MarginTracerHandle {
    /// Return from the fitted editor without clearing independent paint undo.
    /// An editor still carrying compacted screw-channel indices cannot be used.
    pub fn adopt_sculpt_mask(&mut self, editor: &CrownEditor) -> Result<(), JsValue> {
        if !editor.matches_template(self) {
            return Err(JsValue::from_str("牙冠拓扑与模板不一致，无法恢复保护区"));
        }
        let cache = self.crown_cache.as_mut().unwrap();
        cache.paint = editor.paint.clone();
        cache.paint.finish();
        if let Some(data) = cache.sculpt.as_mut() {
            data.surface.refresh_paint(&cache.paint);
        }
        Ok(())
    }

    pub fn sculpt_mask(&self) -> Result<Vec<f32>, JsValue> {
        let cache = self
            .crown_cache
            .as_ref()
            .ok_or_else(|| JsValue::from_str("请先生成牙冠再读取遮罩"))?;
        Ok(cache.paint.snapshot(cache.built.mesh.vertex_count()))
    }
}

macro_rules! mask_api {
    ($owner:ident) => {
        #[wasm_bindgen]
        impl $owner {
            /// Restore a complete mask on this exact vertex indexing. An empty
            /// array resets paint; use clear_sculpt_mask for undoable clearing.
            pub fn set_sculpt_mask(&mut self, weights: &[f32]) -> Result<(), JsValue> {
                let target = self.paint_target()?;
                target
                    .state
                    .replace(target.surface, weights)
                    .map_err(JsValue::from_str)
            }

            #[allow(clippy::too_many_arguments)]
            pub fn paint_sculpt_mask(
                &mut self,
                erase: bool,
                x: f64,
                y: f64,
                z: f64,
                radius: f64,
                strength: f64,
                options: &[f64],
            ) -> Result<Vec<f32>, JsValue> {
                self.paint_target()?
                    .paint(erase, DVec3::new(x, y, z), radius, strength, options)
                    .map_err(JsValue::from_str)
            }

            pub fn clear_sculpt_mask(&mut self) -> Result<Vec<f32>, JsValue> {
                self.paint_target()?
                    .global(Operation::Clear)
                    .map_err(JsValue::from_str)
            }

            pub fn invert_sculpt_mask(&mut self) -> Result<Vec<f32>, JsValue> {
                self.paint_target()?
                    .global(Operation::Invert)
                    .map_err(JsValue::from_str)
            }

            pub fn soften_sculpt_mask(&mut self) -> Result<Vec<f32>, JsValue> {
                self.paint_target()?
                    .global(Operation::Soften)
                    .map_err(JsValue::from_str)
            }

            pub fn undo_sculpt_mask(&mut self) -> Result<Vec<f32>, JsValue> {
                self.paint_target()?
                    .global(Operation::Undo)
                    .map_err(JsValue::from_str)
            }
        }
    };
}

mask_api!(CrownEditor);
mask_api!(MarginTracerHandle);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{ImportedMesh, demo_jaw, make_crown_editor, make_margin_tracer, open_mesh};

    fn sphere() -> CrownEditor {
        make_crown_editor(&ImportedMesh::new(TriMesh::uv_sphere(2., 32, 16), None)).unwrap()
    }

    #[test]
    fn paint_erase_and_global_operations_have_independent_grouped_undo() {
        let mut editor = sphere();
        let original = editor.mesh.clone();
        let empty = editor.sculpt_mask();
        editor.begin_stroke();
        // The face pick wins even when the stale XYZ is on the other side.
        for _ in 0..2 {
            editor
                .paint_sculpt_mask(false, 0., 0., -2., 1., 0.6, &[0.5, 0., 0., 1., 0., 0.])
                .unwrap();
        }
        editor.end_stroke();
        let painted = editor.sculpt_mask();
        assert_eq!(painted[0], 1.);
        assert_eq!(painted.last(), Some(&0.));
        assert!(painted.iter().any(|&v| v > 0. && v < 1.));
        let erased = editor
            .paint_sculpt_mask(true, 0., 0., 2., 1., 0.5, &[])
            .unwrap();
        assert_eq!(erased[0], 0.5);
        assert_eq!(editor.undo_sculpt_mask().unwrap(), painted);
        let softened = editor.soften_sculpt_mask().unwrap();
        // The entire first ring was saturated. Soften its boundary while
        // keeping the centre locked, and diffuse across the next ring.
        assert_eq!(softened[0], 1.);
        assert!(softened[1] < painted[1] && softened[1] > 0.);
        assert!(softened.iter().zip(&painted).any(|(new, old)| new > old));
        let inverted = editor.invert_sculpt_mask().unwrap();
        assert_eq!(inverted[0], 1. - softened[0]);
        assert_eq!(editor.clear_sculpt_mask().unwrap(), empty);
        assert_eq!(editor.undo_sculpt_mask().unwrap(), inverted);
        assert_eq!(editor.undo_sculpt_mask().unwrap(), softened);
        assert_eq!(editor.undo_sculpt_mask().unwrap(), painted);
        assert_eq!(editor.undo_sculpt_mask().unwrap(), empty);
        assert!(editor.paint.undo.is_empty());
        assert!(editor.undo.is_empty());
        assert_eq!(editor.mesh, original);
    }

    #[test]
    fn vertex_protection_survives_bvh_rebuild_transform_reset_and_undo() {
        let mut editor = sphere();
        let mut weights = editor.sculpt_mask();
        weights[0] = 1.;
        editor.set_sculpt_mask(&weights).unwrap();
        let base = editor.mesh.clone();
        editor
            .sculpt(0., 0., 2., 0., 0., 0.03, 1., 1., false)
            .unwrap();
        assert_ne!(editor.mesh, base);
        assert_eq!(editor.mesh.positions[0], base.positions[0]);
        editor.undo().unwrap();
        assert_eq!(editor.mesh, base);
        editor
            .transform(0., 0., 0., 2., 0., 0., 0., 0., 0., 1., 1.)
            .unwrap();
        editor
            .sculpt(2., 0., 2., 0., 0., 0.03, 1., 1., false)
            .unwrap();
        assert_eq!(editor.mesh.positions[0], DVec3::new(2., 0., 2.));
        editor.reset();
        assert_eq!(editor.sculpt_mask(), weights);
        editor
            .precision_brush(1, 0., 0., 2., 0., 0., 0., 1., 1., &[])
            .unwrap();
        assert_eq!(editor.mesh.positions[0], base.positions[0]);
        assert_ne!(editor.mesh, base);
        editor.undo().unwrap();
        editor
            .deform("bulge", 0., 0., 2., 0., 0., 1., 1., 0.05)
            .unwrap();
        assert_eq!(editor.mesh.positions[0], base.positions[0]);
        assert_ne!(editor.mesh, base);
    }

    #[test]
    fn soft_paint_scales_ordinary_dabs_and_arap_handles() {
        let mut editor = sphere();
        let values = vec![0.5; editor.mesh.vertex_count()];
        editor.set_sculpt_mask(&values).unwrap();
        for options in [&[][..], &[0.5, 0., 0., 0., 0., 1., 0., 0.32, 1.][..]] {
            editor
                .precision_brush(0, 0., 0., 2., 0.02, 0., 0., 1.5, 1., options)
                .unwrap();
            assert!((editor.mesh.positions[0].x - 0.01).abs() < 1e-10);
            editor.undo().unwrap();
        }
        let mut mask = values;
        mask[0] = 1.;
        editor.set_sculpt_mask(&mask).unwrap();
        editor
            .precision_brush(
                0,
                0.,
                0.,
                2.,
                0.02,
                0.,
                0.,
                1.5,
                1.,
                &[0.5, 0., 0., 0., 0., 1., 0., 0.32, 1.],
            )
            .unwrap();
        assert_eq!(editor.mesh.positions[0], DVec3::Z * 2.);
    }

    #[test]
    fn invalid_restore_is_atomic_and_cut_keeps_surviving_vertex_weights() {
        let mut editor = sphere();
        let values = editor
            .paint_sculpt_mask(false, 0., 0., 2., 1., 1., &[])
            .unwrap();
        let target = editor.paint_target().unwrap();
        assert!(target.state.replace(target.surface, &[0.1]).is_err());
        for v in [f32::NAN, -0.5, 1.1] {
            let mut invalid = values.clone();
            invalid[0] = v;
            assert!(target.state.replace(target.surface, &invalid).is_err());
        }
        assert_eq!(target.snapshot(), values);
        assert_eq!(target.surface.mask[0], 0.);
        let mut compacted = editor.paint.clone();
        let map: Vec<_> = (0..values.len() as u32)
            .map(|i| if i == 0 { u32::MAX } else { i - 1 })
            .collect();
        let saved = compacted.compact(&map, map.len() - 1);
        assert_eq!(saved.weights, values);
        assert_eq!(compacted.weights, &values[1..]);
        assert_eq!(saved.undo.len(), 1);
        assert!(compacted.undo.is_empty());
        editor.set_sculpt_mask(&[]).unwrap();
        assert!(editor.sculpt_mask().iter().all(|&x| x == 0.));
    }

    #[test]
    fn generated_crown_paint_never_unlocks_lining_or_cervical_band() {
        let jaw = open_mesh(&demo_jaw(16, true).unwrap(), "ply").unwrap();
        let prep = jaw.extract_component(6).unwrap();
        let mut tracer = make_margin_tracer(&prep).unwrap();
        let seed = prep.extreme_vertex(0., 0., -1.);
        let margin = tracer
            .propose_margin(seed[0], seed[1], seed[2], 0., 0., -1.)
            .unwrap();
        tracer
            .set_profile(0.02, 0.2, 0.2, 60., -0.04, 0.34)
            .unwrap();
        let result = tracer
            .design_crown(
                margin.native_points().to_vec(),
                16,
                0.06,
                1.,
                0.5,
                0.5,
                0.08,
            )
            .unwrap();
        assert!(result.crown_closed());
        let locked = tracer.invert_sculpt_mask().unwrap();
        let cache = tracer.crown_cache.as_ref().unwrap();
        let surface = &cache.sculpt.as_ref().unwrap().surface;
        assert!(locked[..cache.outer_offset].iter().all(|&w| w == 0.));
        assert!(surface.mask.iter().all(|&w| w == 0.));
        assert!(locked[cache.outer_offset..].contains(&1.));
        let mut editor = tracer.fitted_editor().unwrap();
        assert_eq!(editor.sculpt_mask(), locked);
        editor.clear_sculpt_mask().unwrap();
        editor.warm_sculpt_index();
        let unlocked = editor.brush_surface.as_ref().unwrap();
        assert_eq!(unlocked.base_mask, unlocked.mask);
        assert!(
            unlocked.mask[..editor.outer_offset]
                .iter()
                .all(|&w| w == 0.)
        );
        assert!(unlocked.mask[editor.outer_offset..].contains(&0.));
        // Editing the fitted copy does not mutate the source crown snapshot.
        assert_eq!(tracer.sculpt_mask().unwrap(), locked);
        tracer.adopt_sculpt_mask(&editor).unwrap();
        assert!(tracer.sculpt_mask().unwrap().iter().all(|&x| x == 0.));
        assert_eq!(tracer.undo_sculpt_mask().unwrap(), locked);
        assert_eq!(editor.undo_sculpt_mask().unwrap(), locked);
    }
}
