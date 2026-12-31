//! Directional relief of measured excursions. Distances are in the same scan
//! frame as the motion simulation. A negative request marks an unobserved
//! vertex and makes it a hard boundary, including during regularization.
use super::{CrownEditor, DVec3, EditMeshResult, check_no_fold, limit_deformation};
use std::collections::BinaryHeap;
use wasm_bindgen::prelude::*;

mod preserve;

const MAX_STEP: f64 = 0.35;
const MAX_TOTAL: f64 = 0.70;
const SLOPE: f64 = 0.5;
type Moves = Vec<(u32, DVec3, DVec3)>;

impl CrownEditor {
    fn relief_moves(
        &self,
        demand: &[f64],
        axis: DVec3,
        original: &[DVec3],
    ) -> Result<Moves, &'static str> {
        let start = self.outer_offset;
        let n = self.mesh.vertex_count();
        let Some(g) = &self.shell else {
            return Err("需要带内冠和边缘分区的当前设计");
        };
        if !self.closed || self.stroke_active || start == 0 || g.axis.dot(axis) >= 0. {
            return Err("请先结束笔画并核对封闭性、内冠及上下颌方向");
        }
        if demand.len() != n - start
            || demand
                .iter()
                .any(|&v| v != -1. && !(0.0..=MAX_STEP).contains(&v))
        {
            return Err("动态咬合测点或减量无效");
        }
        let xyz = &self.mesh.positions;
        let normals = self.mesh.vertex_normals();
        let graph = self.mesh.vertex_adjacency();
        let locked = self.protected();
        // Keep the slope limit in the unedited geometry. Resetting the
        // zero and edge lengths at each pass can triple the final slope.
        let previous: Vec<_> = xyz
            .iter()
            .zip(original)
            .map(|(p, q)| p.distance(*q))
            .collect();
        let mut h = previous.clone();
        let mut active = vec![false; n];
        // Non-negative, finite heights have the same ordering as their bit
        // patterns. This heap propagates max_j(h_j - slope*d_geodesic(i,j)).
        let mut heap = BinaryHeap::new();
        for i in start..n {
            if locked[i]
                || self.paint.weight(i) >= 1.
                || demand[i - start] < 0.
                || normals[i].dot(axis) >= -0.08
            {
                continue;
            }
            active[i] = true;
            h[i] = (previous[i] + demand[i - start]).min(MAX_TOTAL);
            if h[i] > previous[i] {
                heap.push((h[i].to_bits(), i));
            }
        }
        while let Some((bits, i)) = heap.pop() {
            if h[i].to_bits() != bits {
                continue;
            }
            for &k in graph.neighbors(i as u32) {
                let j = k as usize;
                if !active[j] {
                    continue;
                }
                let candidate =
                    (h[i] - SLOPE * original[i].distance(original[j])).min(previous[j] + MAX_STEP);
                if candidate > h[j] {
                    h[j] = candidate;
                    heap.push((candidate.to_bits(), j));
                }
            }
        }
        preserve::blend_transition(xyz, &self.mesh.triangles, axis, demand, &previous, &mut h);
        let mut moves: Moves = (start..n)
            .filter(|&i| h[i] > previous[i])
            .map(|i| (i as u32, xyz[i], xyz[i] + axis * (h[i] - previous[i])))
            .collect();
        // Reuse the sculpting mask, margin band and wall search; these can
        // sharply lower the admissible depth beside a fixed vertex.
        self.constrain_shell(&mut moves);
        h.clone_from_slice(&previous);
        for &(i, p, q) in &moves {
            let j = i as usize;
            let mut cap = MAX_TOTAL * (1. - self.paint.weight(j));
            if previous[j] > 0. {
                // The per-step wall search uses current distances. Also
                // bound the complete sweep to the original wall clearance.
                let hit = g
                    .bvh
                    .closest_point(&g.inner, original[j])
                    .ok_or("无法复核初始壁厚，保留原冠")?;
                cap = cap.min(0.8 * hit.distance);
            }
            h[j] = (previous[j] + p.distance(q)).min(cap).max(previous[j]);
        }
        // Enforce the reverse slope bound next to each protected or thin area.
        // This only decreases available relief, never overrides a constraint.
        use std::cmp::Reverse;
        let mut queue = BinaryHeap::new();
        for &(v, _, _) in &moves {
            let i = v as usize;
            for &k in graph.neighbors(v) {
                let j = k as usize;
                h[i] = h[i]
                    .min(h[j] + SLOPE * original[i].distance(original[j]))
                    .max(previous[i]);
            }
            queue.push(Reverse((h[i].to_bits(), i)));
        }
        while let Some(Reverse((bits, i))) = queue.pop() {
            if h[i].to_bits() != bits {
                continue;
            }
            for &k in graph.neighbors(i as u32) {
                let j = k as usize;
                let bound = (h[i] + SLOPE * original[i].distance(original[j])).max(previous[j]);
                if bound < h[j] {
                    h[j] = bound;
                    queue.push(Reverse((bound.to_bits(), j)));
                }
            }
        }
        for (i, p, q) in &mut moves {
            *q = *p + axis * (h[*i as usize] - previous[*i as usize]);
        }
        moves.retain(|(_, p, q)| p.distance(*q) > 1e-7);
        limit_deformation(&self.mesh, &mut moves);
        if moves.is_empty() {
            return Err("干涉区受保护、壁厚或可用投影限制，保留原冠");
        }
        // A displacement can change a neighbouring face normal, and thus the
        // active wall requirement even at vertices with zero displacement.
        let mut trial = self.mesh.clone();
        let mut affected = vec![false; n];
        for &(v, _, q) in &moves {
            trial.positions[v as usize] = q;
            affected[v as usize] = true;
            for &k in graph.neighbors(v) {
                affected[k as usize] = true;
            }
        }
        let after = trial.vertex_normals();
        let mut clearance = vec![0.; n];
        for i in start..n {
            if !affected[i] {
                continue;
            }
            let Some(hit) = g.bvh.closest_point(&g.inner, trial.positions[i]) else {
                return Err("无法复核局部壁厚，保留原冠");
            };
            let min = g
                .params
                .required_thickness(hit.point, after[i], g.axis, &g.margin);
            if !min.is_finite() || !hit.distance.is_finite() || hit.distance < min - 0.001 {
                return Err("动态调整后未达到局部壁厚要求，保留原冠");
            }
            clearance[i] = hit.distance;
        }
        // A narrow intaglio peak can lie between three admissible vertices.
        // The distance to the inner mesh is 1-Lipschitz. A vertex farther
        // than max thickness + face diameter certifies the whole face.
        let ceiling = g
            .params
            .min_wall
            .max(g.params.min_occlusal)
            .max(g.params.margin_thickness);
        for tri in &trial.triangles {
            let ids = tri.map(|v| v as usize);
            if ids.iter().any(|&i| i < start) || !ids.iter().any(|&i| affected[i]) {
                continue;
            }
            let p = ids.map(|i| trial.positions[i]);
            let diameter = (0..3)
                .map(|i| p[i].distance(p[(i + 1) % 3]))
                .fold(0., f64::max);
            if ids.iter().any(|&i| clearance[i] >= ceiling + diameter) {
                continue;
            }
            let normals = ids.map(|i| after[i]);
            for w in dentcraft_design::crown::face_samples(p) {
                if w.contains(&1.) {
                    continue;
                }
                let point = p[0] * w[0] + p[1] * w[1] + p[2] * w[2];
                let normal = (normals[0] * w[0] + normals[1] * w[1] + normals[2] * w[2])
                    .try_normalize()
                    .ok_or("局部三角面法向异常，保留原冠")?;
                let hit = g
                    .bvh
                    .closest_point(&g.inner, point)
                    .ok_or("无法复核三角面内部壁厚，保留原冠")?;
                let min = g
                    .params
                    .required_thickness(hit.point, normal, g.axis, &g.margin);
                if !min.is_finite() || !hit.distance.is_finite() || hit.distance < min - 0.001 {
                    return Err("动态调整后三角面内部壁厚不足，保留原冠");
                }
            }
        }
        Ok(moves)
    }
}

#[wasm_bindgen]
impl CrownEditor {
    /// One reversible, bounded reduction. The Worker first applies this exact
    /// operation to a private draft and replays all excursions before commit.
    pub fn dynamic_relief(
        &mut self,
        demand: &[f64],
        upper: bool,
    ) -> Result<EditMeshResult, JsValue> {
        let dir = if upper { DVec3::Z } else { -DVec3::Z };
        let moved = self
            .relief_moves(demand, dir, &self.mesh.positions)
            .map_err(JsValue::from_str)?;
        check_no_fold(&self.mesh, &moved)?;
        Ok(self.apply_vertex_moves(&moved))
    }

    /// Replay one to three measured passes as one reversible edit. Each
    /// pass is checked against its current geometry as well as the original
    /// cumulative slope and depth budget. A failed pass commits nothing.
    pub fn dynamic_relief_series(
        &mut self,
        demands: &[f64],
        upper: bool,
    ) -> Result<EditMeshResult, JsValue> {
        let count = self.mesh.vertex_count() - self.outer_offset;
        if count == 0
            || !demands.len().is_multiple_of(count)
            || !(1..=3).contains(&(demands.len() / count))
        {
            return Err(JsValue::from_str("动态精修轮数或采样数量无效"));
        }
        if demands.len() == count {
            return self.dynamic_relief(demands, upper);
        }
        let dir = if upper { DVec3::Z } else { -DVec3::Z };
        let original = self.mesh.positions.clone();
        let outcome = (|| -> Result<(), JsValue> {
            for demand in demands.chunks_exact(count) {
                let step = self
                    .relief_moves(demand, dir, &original)
                    .map_err(JsValue::from_str)?;
                check_no_fold(&self.mesh, &step)?;
                for (i, _, q) in step {
                    self.mesh.positions[i as usize] = q;
                }
            }
            Ok(())
        })();
        let preview = std::mem::replace(&mut self.mesh.positions, original);
        outcome?;
        let moves: Moves = preview
            .into_iter()
            .enumerate()
            .skip(self.outer_offset)
            .filter_map(|(i, q)| {
                let p = self.mesh.positions[i];
                (p != q).then_some((i as u32, p, q))
            })
            .collect();
        check_no_fold(&self.mesh, &moves)?;
        Ok(self.apply_vertex_moves(&moves))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{demo_jaw, make_margin_tracer, open_mesh};

    #[test]
    fn bounded_sweep_preserves_unobserved_inner_and_protected_vertices_and_undo() {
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
        tracer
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
        let mut ed = tracer.fitted_editor().unwrap();
        let offset = ed.outer_offset;
        let before = ed.mesh.positions.clone();
        let z = before[offset..]
            .iter()
            .map(|p| p.z)
            .fold(f64::INFINITY, f64::min);
        let mut mask = vec![0.; before.len()];
        let mut demand = vec![0.; before.len() - offset];
        for i in offset..before.len() {
            if before[i].z - z < 0.5 {
                demand[i - offset] = if i.is_multiple_of(9) { -1. } else { 0.18 };
                if i.is_multiple_of(7) {
                    mask[i] = 1.;
                }
            }
        }
        ed.set_sculpt_mask(&mask).unwrap();
        assert!(ed.relief_moves(&[], DVec3::Z, &before).is_err());
        assert!(ed.relief_moves(&demand, -DVec3::Z, &before).is_err());
        assert!(
            ed.relief_moves(&vec![-1.; demand.len()], DVec3::Z, &before)
                .is_err()
        );
        assert!(ed.undo.is_empty());
        let res = ed.dynamic_relief(&demand, true).unwrap();
        assert!(res.closed() && res.undo_steps() == 1);
        assert!(ed.self_intersection().is_empty());
        assert_ne!(before, ed.mesh.positions);
        for (i, p) in before.iter().enumerate() {
            let delta = ed.mesh.positions[i] - *p;
            if i < offset || mask[i] == 1. || demand[i - offset] < 0. {
                assert_eq!(delta, DVec3::ZERO);
            }
            assert_eq!(delta.x, 0.);
            assert_eq!(delta.y, 0.);
            assert!((0.0..=0.1800001).contains(&delta.z));
        }
        ed.undo().unwrap();
        assert_eq!(before, ed.mesh.positions);
        let res = ed.dynamic_relief_series(&demand.repeat(2), true).unwrap();
        assert!(res.closed() && res.undo_steps() == 1);
        assert!(ed.self_intersection().is_empty());
        for (i, p) in before.iter().enumerate() {
            let delta = ed.mesh.positions[i] - *p;
            if i < offset || mask[i] == 1. || demand[i - offset] < 0. {
                assert_eq!(delta, DVec3::ZERO);
            }
            assert_eq!(delta.x, 0.);
            assert_eq!(delta.y, 0.);
            assert!((0.0..=0.3600001).contains(&delta.z));
        }
        ed.undo().unwrap();
        assert_eq!(before, ed.mesh.positions);
    }
}
