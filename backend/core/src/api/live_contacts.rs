//! A single active contact overlay for brush strokes. The reference scan is
//! immutable and owns its BVH. Only changed outer vertices are remeasured.
//! A preview never substitutes for the post-stroke face and area checks.
use super::{Bvh, CrownEditor, HeatmapResult, ImportedMesh, MarginTracerHandle, TriMesh};
use glam::DVec3;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct LiveContactMap {
    scan: TriMesh,
    bvh: Bvh,
    projection: Option<(DVec3, f64)>,
    last: Vec<DVec3>,
    values: Vec<f32>,
    offset: usize,
    sampled: usize,
}

impl LiveContactMap {
    fn new(scan: &TriMesh, direction: Option<DVec3>) -> Option<Self> {
        if scan.is_empty() {
            return None;
        }
        let projection = direction.map(|dir| {
            // Same envelope as tools::occlusion_heatmap. Starting at the
            // vertex itself would hide negative gaps on overlapping crowns.
            let plane = scan
                .positions
                .iter()
                .map(|p| p.dot(dir))
                .fold(f64::INFINITY, f64::min)
                - 1.0;
            (dir, plane)
        });
        Some(Self {
            scan: scan.clone(),
            bvh: Bvh::build(scan),
            projection,
            last: Vec::new(),
            values: Vec::new(),
            offset: 0,
            sampled: 0,
        })
    }

    // Prime the preview with the exact overlay. Always remeasure the entire
    // surface when the user releases the brush, reusing only the scan BVH.
    fn measure(
        &mut self,
        mesh: &TriMesh,
        offset: usize,
        threshold: f64,
    ) -> Result<HeatmapResult, JsValue> {
        let Some((dir, _)) = self.projection else {
            return Err(JsValue::from_str("缺少对颌模型"));
        };
        if !(0.01..=2.0).contains(&threshold) {
            return Err(JsValue::from_str("咬合接触阈值超出允许范围（0.01–2.0 mm）"));
        }
        let result =
            super::tools::occlusion_heatmap(mesh, &self.scan, dir, threshold, &self.bvh, offset)?;
        self.last.clone_from(&mesh.positions);
        self.values.clone_from(&result.values);
        self.offset = offset;
        self.sampled = mesh.positions.len() - offset;
        Ok(result)
    }

    fn update(&mut self, mesh: &TriMesh, offset: usize) -> Vec<f32> {
        let count = mesh.positions.len();
        if self.last.len() != count || self.offset != offset {
            self.offset = offset;
            self.last = vec![DVec3::NAN; count];
            self.values = vec![f32::NAN; count];
        }
        let mut changed = Vec::new();
        for i in offset..count {
            let p = mesh.positions[i];
            if self.last[i] != p {
                self.last[i] = p;
                changed.push(i as u32);
            }
        }
        self.sampled = changed.len();
        if let Some((dir, plane)) = self.projection {
            for i in changed {
                let p = mesh.positions[i as usize];
                let back = p.dot(dir) - plane;
                self.values[i as usize] = self
                    .bvh
                    .raycast(&self.scan, p - dir * back, dir)
                    .map_or(f32::NAN, |hit| (hit.t - back) as f32);
            }
        } else if !changed.is_empty() {
            let updated =
                dentcraft_design::signed_distance_map(mesh, &changed, &self.scan, &self.bvh);
            for (i, d) in changed.into_iter().zip(updated) {
                self.values[i as usize] = d as f32;
            }
        }
        self.values.clone()
    }
}

#[wasm_bindgen]
impl LiveContactMap {
    pub fn measure_generated(
        &mut self,
        tracer: &MarginTracerHandle,
        threshold: f64,
    ) -> Result<HeatmapResult, JsValue> {
        let c = tracer
            .crown_cache
            .as_ref()
            .ok_or_else(|| JsValue::from_str("请先生成牙冠"))?;
        self.measure(&c.built.mesh, c.outer_offset, threshold)
    }

    pub fn measure_edited(
        &mut self,
        editor: &CrownEditor,
        threshold: f64,
    ) -> Result<HeatmapResult, JsValue> {
        self.measure(&editor.mesh, editor.outer_offset, threshold)
    }

    #[wasm_bindgen(getter)]
    pub fn sampled(&self) -> usize {
        self.sampled
    }

    pub fn generated(&mut self, tracer: &MarginTracerHandle) -> Vec<f32> {
        match tracer.crown_cache.as_ref() {
            Some(c) => self.update(&c.built.mesh, c.outer_offset),
            None => Vec::new(),
        }
    }

    pub fn edited(&mut self, editor: &CrownEditor) -> Vec<f32> {
        self.update(&editor.mesh, editor.outer_offset)
    }
}

#[wasm_bindgen]
impl MarginTracerHandle {
    pub fn live_neighbor(&self, slot: usize) -> Option<LiveContactMap> {
        if slot > 1 || self.prescription.local {
            return None;
        }
        LiveContactMap::new(self.prescription.scans[slot].as_ref()?, None)
    }
}

#[wasm_bindgen]
impl ImportedMesh {
    /// Euclidean distances in the scan frame, for excursion samples whose
    /// vertical line misses the mesh. Never substitute these for signed gaps.
    pub fn surface_distances(&self, xyz: &[f64]) -> Vec<f64> {
        if !xyz.len().is_multiple_of(3) {
            return Vec::new();
        }
        let bvh = self.bvh();
        xyz.chunks_exact(3)
            .map(|p| {
                let q = DVec3::from_slice(p);
                if !q.is_finite() {
                    return f64::NAN;
                }
                bvh.closest_point(&self.mesh, q)
                    .map_or(f64::NAN, |hit| hit.distance)
            })
            .collect()
    }

    pub fn live_opposition(&self, upper: bool) -> Option<LiveContactMap> {
        LiveContactMap::new(&self.mesh, Some(if upper { -DVec3::Z } else { DVec3::Z }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plane() -> TriMesh {
        TriMesh::new(vec![DVec3::ZERO, DVec3::X, DVec3::Y], vec![[0, 1, 2]])
    }

    #[test]
    fn off_projection_queries_measure_edges_and_preserve_missing_values() {
        let scan = ImportedMesh::new(plane(), None);
        let d = scan.surface_distances(&[2., 0., 0., 0.5, 0.25, -2., 0., f64::NAN, 1.]);
        assert_eq!(&d[..2], &[1., 2.]);
        assert!(d[2].is_nan());
        assert!(scan.surface_distances(&[1., 2.]).is_empty());
        let empty = ImportedMesh::new(TriMesh::default(), None);
        assert!(empty.surface_distances(&[0., 0., 0.])[0].is_nan());
    }

    #[test]
    fn neighbor_only_remeasures_changed_outer_vertices() {
        let reference = plane();
        let mut mesh = plane();
        let mut map = LiveContactMap::new(&reference, None).unwrap();
        let first = map.update(&mesh, 1);
        assert_eq!(map.sampled(), 2);
        assert!(first[0].is_nan());
        assert_eq!(&first[1..], &[0.0, 0.0]);
        mesh.positions[1].z -= 0.25;
        let second = map.update(&mesh, 1);
        assert_eq!(map.sampled(), 1);
        assert_eq!(&second[1..], &[-0.25, 0.0]);
        map.update(&mesh, 1);
        assert_eq!(map.sampled(), 0);
        assert_eq!(map.update(&mesh, 0)[0], 0.0);
        assert_eq!(map.sampled(), 3);
    }

    #[test]
    fn both_arch_directions_preserve_negative_and_missing_gaps() {
        for dir in [DVec3::Z, -DVec3::Z] {
            let mut mesh = plane();
            let mut map = LiveContactMap::new(&plane(), Some(dir)).unwrap();
            let p = DVec3::new(0.25, 0.25, 0.);
            mesh.positions[0] = p - 0.125 * dir;
            assert_eq!(map.update(&mesh, 0)[0], 0.125);
            mesh.positions[0] = p + 0.125 * dir;
            assert_eq!(map.update(&mesh, 0)[0], -0.125);
            assert_eq!(map.sampled(), 1);
            mesh.positions[0] = p + DVec3::X;
            assert!(map.update(&mesh, 0)[0].is_nan());
        }
    }
}
