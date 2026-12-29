//! Restricted quality-improving retriangulation for a picked patch.

use super::{
    CrownEditor, DVec3, EditMeshResult, ShellGuard, TriMesh, brush, crown_quality, tools::CrownUndo,
};
use std::collections::{BTreeMap, HashSet};
use wasm_bindgen::prelude::*;

fn minimum_angle([a, b, c]: [DVec3; 3]) -> f64 {
    let area = (b - a).cross(c - a).length();
    let cosine_numerator = (b - a)
        .dot(c - a)
        .max((a - b).dot(c - b))
        .max((a - c).dot(b - c));
    area.atan2(cosine_numerator)
}

// Replacing diagonal AB by CD keeps the oriented perimeter B-C-A-D-B.
// Reject concavity, sharp folds and changes in surface height > 3 microns
// at the projected diagonal crossing. No vertex is displaced or renumbered.
fn improves([a, b, c, d]: [DVec3; 4], guard: Option<&ShellGuard>) -> bool {
    let old = minimum_angle([a, b, c]).min(minimum_angle([b, a, d]));
    if old.to_degrees() >= 25. {
        return false;
    }
    let next = minimum_angle([c, d, b]).min(minimum_angle([d, c, a]));
    if next < old + 2_f64.to_radians() {
        return false;
    }
    let normal = (b - a).cross(c - a).normalize_or_zero();
    let n2 = (a - b).cross(d - b).normalize_or_zero();
    let n3 = (d - c).cross(b - c).normalize_or_zero();
    let n4 = (c - d).cross(a - d).normalize_or_zero();
    if [n2, n3, n4]
        .iter()
        .any(|n| normal.dot(*n) < 8_f64.to_radians().cos())
    {
        return false;
    }
    let cross = (b - a).cross(d - c).dot(normal);
    if cross.abs() < 1e-14 {
        return false;
    }
    let u = (c - a).cross(d - c).dot(normal) / cross;
    let v = (c - a).cross(b - a).dot(normal) / cross;
    if !(0.001..0.999).contains(&u)
        || !(0.001..0.999).contains(&v)
        || a.lerp(b, u).distance(c.lerp(d, v)) > 0.003
    {
        return false;
    }
    if let Some(g) = guard {
        for (q, n) in [
            ((b + c + d) / 3., n3),
            ((a + c + d) / 3., n4),
            (c.lerp(d, v), normal),
            (c.lerp(d, 0.25), n3),
            (c.lerp(d, 0.5), n3),
            (c.lerp(d, 0.75), n4),
        ] {
            let Some(hit) = g.bvh.closest_point(&g.inner, q) else {
                return false;
            };
            if hit.distance < g.params.required_thickness(hit.point, n, g.axis, &g.margin) {
                return false;
            }
        }
    }
    true
}

fn flip_patch(
    mesh: &mut TriMesh,
    ids: &[u32],
    guard: Option<&ShellGuard>,
) -> Vec<(usize, [u32; 3])> {
    let free: HashSet<_> = ids.iter().copied().collect();
    let adj = mesh.vertex_adjacency();
    let mut edges = BTreeMap::new();
    let mut touched = HashSet::new();
    let mut undo = Vec::new();
    // Work on disjoint quads. Incidence stays valid for each remaining quad.
    for &vertex in ids {
        for &face in adj.faces(vertex) {
            let j = face as usize;
            let f = mesh.triangles[j];
            if f.iter().min() != Some(&vertex)
                || !f.iter().all(|i| free.contains(i) && !touched.contains(i))
            {
                continue;
            }
            for k in 0..3 {
                let (a, b, c) = (f[k], f[(k + 1) % 3], f[(k + 2) % 3]);
                let Some(&(i, d)) = edges.get(&(b, a)) else {
                    edges.insert((a, b), (j, c));
                    continue;
                };
                if touched.contains(&d) || adj.neighbors(c).contains(&d) {
                    continue;
                }
                let quad = [a, b, c, d].map(|v| mesh.positions[v as usize]);
                if !improves(quad, guard) {
                    continue;
                }
                undo.extend([(j, f), (i, mesh.triangles[i])]);
                mesh.triangles[j] = [c, d, b];
                mesh.triangles[i] = [d, c, a];
                touched.extend([a, b, c, d]);
                break;
            }
        }
    }
    undo
}

#[wasm_bindgen]
impl CrownEditor {
    pub fn refine_patch(
        &mut self,
        hit: &[f64],
        radius: f64,
        profile: &[f64],
    ) -> Result<EditMeshResult, JsValue> {
        if hit.len() != 3
            || !hit.iter().all(|x| x.is_finite())
            || !(0.3..=6.).contains(&radius)
            || self.stroke_active
            || !self.closed
            || !self.mesh.is_consistently_oriented()
        {
            return Err(JsValue::from_str(
                "需在闭合、朝向一致的牙冠上单击优化，请先结束当前笔画",
            ));
        }
        let profile = brush::Profile::parse(profile).map_err(JsValue::from_str)?;
        let stamp = brush::Stamp {
            hit: DVec3::from_slice(hit),
            mode: 7,
            radius,
            profile,
            delta: DVec3::ZERO,
            strength: 1.,
        };
        self.ensure_brush_surface();
        let ids = self
            .brush_surface
            .as_mut()
            .unwrap()
            .refine_vertices(&self.mesh, &stamp);
        let mut trial = self.mesh.clone();
        let undo = flip_patch(
            &mut trial,
            &ids,
            self.shell.as_ref().or(self.imported_guard.as_ref()),
        );
        if undo.is_empty() {
            return Err(JsValue::from_str(
                "局部没有可安全优化的细长三角面，网格保持原样",
            ));
        }
        if !trial.is_closed() || !trial.is_consistently_oriented() {
            return Err(JsValue::from_str("优化后拓扑不可靠，已保留原始网格"));
        }
        crown_quality::check_surface(&trial)?;
        self.mesh = trial;
        self.record_undo(CrownUndo::Edges(undo));
        self.brush_surface = None;
        self.adjacency = None;
        Ok(self.result())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_improve_flat_unprotected_quads() {
        let q = [DVec3::NEG_X, DVec3::X, DVec3::Y * 0.3, DVec3::NEG_Y * 0.3];
        assert!(improves(q, None));
        let mut raised = q;
        raised[3].z = 0.02;
        assert!(!improves(raised, None));
        let mut m = TriMesh::new(q.to_vec(), vec![[0, 1, 2], [1, 0, 3]]);
        assert!(flip_patch(&mut m, &[0, 1, 2], None).is_empty());
        let undo = flip_patch(&mut m, &[0, 1, 2, 3], None);
        assert_eq!(undo.len(), 2);
        assert_eq!(m.positions, q);
        assert!(m.triangles.iter().all(|t| t.contains(&2) && t.contains(&3)));
        for (i, t) in undo {
            m.triangles[i] = t;
        }
        assert_eq!(m.triangles, [[0, 1, 2], [1, 0, 3]]);
    }
}
