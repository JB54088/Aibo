//! One in-memory restore point per open editor. Keep history and protected
//! surfaces intact, but never copy a live brush stroke or its solver caches.
use super::*;

#[wasm_bindgen]
impl CrownEditor {
    pub fn edit_checkpoint(&self) -> CrownEditor {
        Self {
            original_guard: self.original_guard.clone(),
            original_offset: self.original_offset,
            original_ids: self.original_ids,
            partition: self.partition,
            shell: self.shell.clone(),
            outer_offset: self.outer_offset,
            mesh: self.mesh.clone(),
            original_mesh: self.original_mesh.clone(),
            undo: self.undo.clone(),
            redo: self.redo.clone(),
            adjacency: None,
            brush_surface: None,
            paint: self.paint.clone(),
            imported_guard: self.imported_guard.clone(),
            anchors: self.anchors.clone(),
            original_anchors: self.original_anchors.clone(),
            closed: self.closed,
            stroke_active: false,
            stroke_entry_open: false,
        }
    }
}

#[wasm_bindgen]
impl MarginTracerHandle {
    pub fn edit_checkpoint(&self) -> MarginTracerHandle {
        Self {
            tracer: self.tracer.clone(),
            mesh: self.mesh.clone(),
            bvh: self.bvh.clone(),
            margin: self.margin.clone(),
            axis: self.axis,
            crown_cache: self.crown_cache.as_ref().map(CrownBuildCache::checkpoint),
            shape: self.shape,
            prescription: self.prescription.clone(),
            pending_prescription: None,
        }
    }
}

impl CrownBuildCache {
    fn checkpoint(&self) -> Self {
        Self {
            inner: self.inner.clone(),
            inner_bvh: self.inner_bvh.clone(),
            inner_margin: self.inner_margin.clone(),
            template_mesh: self.template_mesh.clone(),
            landmarks: self.landmarks.clone(),
            template_cervical: self.template_cervical.clone(),
            base_placement: self.base_placement,
            placement: self.placement,
            fdi: self.fdi,
            build_params: self.build_params,
            built: self.built.clone(),
            outer_offset: self.outer_offset,
            paint: self.paint.clone(),
            undo: self.undo.clone(),
            stroke_active: false,
            stroke_entry_open: false,
            sculpt: self.sculpt.as_ref().map(|s| SculptData {
                redo: s.redo.clone(),
                closed: s.closed,
                surface: brush::Surface::new(
                    &self.built.mesh,
                    self.outer_offset,
                    &self.inner_margin,
                    &tools::anatomical_vertices(self),
                ).with_paint(&self.paint),
                vertex_thickness: s.vertex_thickness.clone(),
                base_positions: s.base_positions.clone(),
                base_min_thickness: s.base_min_thickness,
                refit_summary: s.refit_summary.clone(),
            }),
        }
    }
}
