//! Bind a measured intaglio to a registered, finished restoration.
//! A vertex permutation keeps every input triangle in its original order.
use super::{BuildParams, Bvh, CrownEditor, DVec3, ShellGuard, TriMesh};
use std::sync::Arc;
use wasm_bindgen::prelude::*;

fn targets(minimum: f64, edge: f64) -> Result<BuildParams, &'static str> {
    if !(0.3..=3.).contains(&minimum) || !(0.03..=minimum).contains(&edge) || edge > 1. {
        return Err("请检查导入冠的最小厚度和颈缘厚度");
    }
    Ok(BuildParams {
        min_wall: minimum,
        min_occlusal: minimum,
        margin_thickness: edge,
        ..Default::default()
    })
}

#[wasm_bindgen]
impl CrownEditor {
    /// Only valid before the first edit. Unlike the paint mask this lock
    /// survives erasing, inversion, smoothing and resetting the crown.
    pub fn bind_imported_lining(
        &mut self,
        inner: &[u8],
        margin: &[f64],
        axis: &[f64],
        minimum: f64,
        edge: f64,
    ) -> Result<(), JsValue> {
        self.bind_lining(inner, margin, axis, minimum, edge)
            .map_err(JsValue::from_str)
    }

    /// Change only the guard used by future edits, never rebuild the STL.
    pub fn imported_targets(&mut self, minimum: f64, edge: f64) -> Result<(), JsValue> {
        let params = targets(minimum, edge).map_err(JsValue::from_str)?;
        if let (Some(current), Some(original)) = (&mut self.shell, &mut self.original_guard) {
            current.params = params;
            original.params = params;
            Ok(())
        } else {
            Err(JsValue::from_str("未绑定可靠内壁，无法更新编辑保护参数"))
        }
    }
}

impl CrownEditor {
    fn bind_lining(
        &mut self,
        inner: &[u8],
        margin: &[f64],
        axis: &[f64],
        minimum: f64,
        edge: f64,
    ) -> Result<(), &'static str> {
        let params = targets(minimum, edge)?;
        let n = self.mesh.vertex_count();
        if inner.len() != n
            || inner.iter().any(|&v| v > 1)
            || margin.len() < 9
            || margin.len() % 3 != 0
            || axis.len() != 3
            || !margin.iter().all(|x| x.is_finite())
            || !self.closed
            || !self.mesh.is_consistently_oriented()
            || self.outer_offset != 0
            || self.stroke_active
            || self.paint.has_protection()
            || !self.undo.is_empty()
            || !self.redo.is_empty()
        {
            return Err("牙冠网格、边缘线或分区不满足绑定条件");
        }
        let axis = DVec3::from_slice(axis)
            .try_normalize()
            .ok_or("无效就位方向")?;
        let margin: Vec<_> = margin.chunks_exact(3).map(DVec3::from_slice).collect();
        let mut remap = vec![0; n];
        let mut positions = Vec::with_capacity(n);
        let offset = inner.iter().filter(|&&v| v == 1).count();
        if offset < 3 || n - offset < 3 {
            return Err("内外冠分区不完整");
        }
        for value in [1, 0] {
            for (i, &v) in inner.iter().enumerate() {
                if v == value {
                    remap[i] = positions.len() as u32;
                    positions.push(self.mesh.positions[i]);
                }
            }
        }
        let faces: Vec<_> = self
            .mesh
            .triangles
            .iter()
            .map(|t| t.map(|i| remap[i as usize]))
            .collect();
        let lining = TriMesh::new(
            positions[..offset].to_vec(),
            faces
                .iter()
                .copied()
                .filter(|t| t.iter().all(|&v| (v as usize) < offset))
                .collect(),
        );
        if lining.is_empty() || lining.triangle_count() == faces.len() {
            return Err("内表面无有效三角面");
        }
        let area = -(0..lining.triangle_count())
            .map(|i| lining.triangle_cross(i))
            .sum::<DVec3>();
        if area.dot(axis) <= 0. {
            return Err("内壁方向与就位轴不一致，请检查配准");
        }
        let guard = ShellGuard {
            bvh: Bvh::build(&lining),
            inner: lining,
            margin,
            params,
            axis,
        };
        self.mesh = TriMesh::new(positions, faces);
        self.original_mesh = Arc::new(self.mesh.clone());
        self.outer_offset = offset;
        self.original_offset = offset;
        self.original_guard = Some(Box::new(guard.clone()));
        self.shell = Some(guard);
        self.adjacency = None;
        self.brush_surface = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{
        ImportedMesh, draft::restore_crown_draft, make_crown_editor, tools::CrownUndo,
    };

    fn bound() -> CrownEditor {
        let (x, y, z) = (DVec3::X, DVec3::Y, DVec3::Z);
        let mesh = TriMesh::new(
            vec![DVec3::ZERO, z, x, x + z, y, y + z],
            vec![
                [1, 3, 5],
                [0, 4, 2],
                [0, 2, 3],
                [0, 3, 1],
                [2, 4, 5],
                [2, 5, 3],
                [4, 0, 1],
                [4, 1, 5],
            ],
        );
        let mut ed = make_crown_editor(&ImportedMesh::new(mesh, None)).unwrap();
        let before = ed.mesh.clone();
        ed.bind_lining(
            &[1, 0, 1, 0, 1, 0],
            &[0., 0., 0., 1., 0., 0., 0., 1., 0.],
            &[0., 0., 1.],
            0.5,
            0.1,
        )
        .unwrap();
        for (t, s) in before.triangles.iter().zip(&ed.mesh.triangles) {
            assert_eq!(
                t.map(|i| before.positions[i as usize]),
                s.map(|i| ed.mesh.positions[i as usize])
            );
        }
        assert_eq!(ed.outer_offset, 3);
        assert_eq!(ed.shell.as_ref().unwrap().inner.triangle_count(), 1);
        ed
    }

    #[test]
    fn registered_case_preserves_facets_and_undo_across_restore() {
        let source = bound();
        let mut ed = bound();
        let old = ed.mesh.positions[4];
        ed.record_undo(CrownUndo::Verts(vec![(4, old)]));
        ed.mesh.positions[4] += DVec3::Z * 0.01;
        let mut history = ed.case_history();
        let mut resumed = restore_crown_draft(&ed.crown_draft().unwrap()).unwrap();
        resumed.read_history(&history, &source).unwrap();
        resumed.undo().unwrap();
        assert_eq!(resumed.mesh.positions, source.mesh.positions);
        resumed.redo().unwrap();
        assert_eq!(resumed.mesh.positions, ed.mesh.positions);
        history[8] ^= 1;
        assert!(resumed.read_history(&history, &source).is_none());
        resumed.reset();
        assert_eq!(resumed.mesh.positions, source.mesh.positions);
    }
}
