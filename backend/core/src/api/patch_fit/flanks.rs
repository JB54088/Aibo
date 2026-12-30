//! Local proximal measurements use a connected set of original *open* scan
//! triangles. No projected cap, synthetic wall or inside/outside assumption.
use super::*;

pub(in crate::api) struct LocalFlank {
    ids: Vec<u32>,
    mesh: TriMesh,
    bvh: Bvh,
    border: Vec<bool>,
    inward: DVec3,
    area: f64,
    issue: Option<&'static str>,
}

pub(super) fn extract(
    patch: &TriMesh,
    n: &Neighbourhood,
    axis: DVec3,
    mesial: DVec3,
    oriented: bool,
) -> [Option<LocalFlank>; 2] {
    let mut sides: [Vec<u32>; 2] = Default::default();
    for (i, tri) in patch.triangles.iter().enumerate() {
        if !tri.iter().all(|&v| n.included[v as usize]) {
            continue;
        }
        let p = patch.triangle(i);
        let slot = usize::from((p[0] - n.center).dot(mesial) < 0.);
        let inward = if slot == 0 { -mesial } else { mesial };
        // Reject bridges over holes and the occlusal cap. Winding must point
        // toward the preparation, not away like a wall on the stump itself.
        if p.iter().any(|&q| (q - n.center).dot(inward) >= 0.)
            || (0..3).any(|j| p[j].distance(p[(j + 1) % 3]) > 1.)
            || patch.triangle_cross(i).normalize_or_zero().dot(inward) <= 0.12
        {
            continue;
        }
        sides[slot].push(i as u32);
    }
    std::array::from_fn(|slot| {
        let ids = &sides[slot];
        let inward = if slot == 0 { -mesial } else { mesial };
        let raw = patch.extract_triangles(ids);
        let projected = |part: &[u32]| {
            part.iter()
                .map(|&i| raw.triangle_cross(i as usize).dot(inward) * 0.5)
                .sum::<f64>()
        };
        let mut parts = raw
            .connected_components()
            .into_iter()
            .map(|part| (projected(&part), part))
            .collect::<Vec<_>>();
        parts.sort_by(|a, b| b.0.total_cmp(&a.0));
        let (support, part) = parts.first()?;
        let ids: Vec<_> = part.iter().map(|&i| ids[i as usize]).collect();
        let mesh = patch.extract_triangles(&ids);
        let area = (0..mesh.triangle_count())
            .map(|i| mesh.triangle_cross(i).length() * 0.5)
            .sum();
        // Gingiva can form a large, coherent wall. Require both projected
        // area and sampling support at cusp level: neither dense speckles
        // nor a few coarse triangles on their own provide good evidence.
        let high_count = mesh
            .positions
            .iter()
            .filter(|&&p| (p - n.center).dot(axis) >= n.high)
            .count();
        let high = (0..mesh.triangle_count())
            .filter(|&i| {
                let [a, b, c] = mesh.triangle(i);
                ((a + b + c) / 3. - n.center).dot(axis) >= n.high
            })
            .map(|i| mesh.triangle_cross(i).dot(inward) * 0.5)
            .sum::<f64>();
        let mut border = vec![false; mesh.vertex_count()];
        for ([a, b], adj) in mesh.edge_map() {
            if adj.len() != 2 {
                border[a as usize] = true;
                border[b as usize] = true;
            }
        }
        let span = |dir: DVec3| {
            let (lo, hi) = mesh
                .positions
                .iter()
                .map(|p| p.dot(dir))
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), x| {
                    (a.min(x), b.max(x))
                });
            hi - lo
        };
        let issue = if !oriented {
            Some("牙弓方向证据不足，近远中仅为推测")
        } else if ids.len() < 12
            || *support < 0.5
            || span(axis) < 0.6
            || span(axis.cross(inward)) < 0.6
            || border.iter().filter(|&&b| !b).count() < 3
        {
            Some("有效邻面覆盖不足")
        } else if !mesh.is_consistently_oriented() {
            Some("分片边不可定向或非流形")
        } else if high < 0.10 * support || high_count * 10 < mesh.vertex_count() {
            Some("高位邻面覆盖不足，无法排除牙龈")
        } else if parts.get(1).is_some_and(|alt| alt.0 >= 0.35 * support) {
            Some("多处不连通邻面，无法唯一定位")
        } else {
            None
        };
        let bvh = Bvh::build(&mesh);
        Some(LocalFlank {
            ids,
            mesh,
            bvh,
            border,
            inward,
            area,
            issue,
        })
    })
}

// Only estimate local contact. Beyond the fitting influence band a clipped
// arch surface is not a reliable proxy for the rest of the adjacent tooth.
const BAND: f64 = 1.5;

impl LocalFlank {
    // Keep an unsigned bound even where the sign is unsupported. This lets
    // the sampling pass skip distant faces without treating NaN as clearance.
    fn probe(&self, p: DVec3) -> (f64, f64) {
        let Some(hit) = self.bvh.closest_point(&self.mesh, p) else {
            return (f64::INFINITY, f64::NAN);
        };
        let d = hit.distance;
        let i = hit.triangle as usize;
        let n = self.mesh.triangle_cross(i).normalize_or_zero();
        let dot = (p - hit.point).dot(n);
        if d > BAND
            || self.mesh.triangles[i]
                .iter()
                .any(|&v| self.border[v as usize])
            || n.dot(self.inward) < 0.25
            || dot.abs() < 0.65 * d
        {
            return (d, f64::NAN);
        }
        // An open surface has no signed volume. A negative *local*
        // normal separation also needs a crossing back toward the stump.
        if d > 1e-8
            && dot < 0.
            && !self
                .bvh
                .raycast(&self.mesh, p, self.inward)
                .is_some_and(|h| h.t <= 4. * d + 0.05)
        {
            return (d, f64::NAN);
        }
        (d, d.copysign(dot))
    }

    fn measure(&self, mesh: &TriMesh, offset: usize) -> Option<(f64, Vec<f64>)> {
        if self.issue.is_some() || offset >= mesh.vertex_count() {
            return None;
        }
        let (bound, values): (Vec<_>, Vec<_>) = mesh.positions[offset..]
            .iter()
            .map(|&p| self.probe(p))
            .unzip();
        let mut min = values.iter().copied().fold(f64::INFINITY, f64::min);
        for tri in &mesh.triangles {
            if tri.iter().any(|&v| (v as usize) < offset) {
                continue;
            }
            let p = tri.map(|v| mesh.positions[v as usize]);
            let indices = tri.map(|v| v as usize - offset);
            let edge = (0..3)
                .map(|i| p[i].distance(p[(i + 1) % 3]))
                .fold(0., f64::max);
            // Unsigned distance to any triangle set is 1-Lipschitz. For
            // positive, supported vertices only refine near the best gap or a
            // possible crossing. Inspect both sides of a measured overlap.
            let threshold = if indices.iter().all(|&i| values[i] >= 0.) {
                min.clamp(0., BAND)
            } else {
                BAND
            };
            if indices.iter().any(|&i| bound[i] - edge > threshold) {
                continue;
            }
            for w in dentcraft_design::crown::face_samples(p) {
                if !w.contains(&1.) {
                    let q = p[0] * w[0] + p[1] * w[1] + p[2] * w[2];
                    min = min.min(self.probe(q).1);
                }
            }
        }
        min.is_finite().then_some((min, values))
    }
}

impl Prescription {
    pub(in crate::api) fn local_surface(&self, slot: usize) -> Option<&TriMesh> {
        self.flanks.get(slot)?.as_ref().map(|f| &f.mesh)
    }

    pub(in crate::api) fn local_gaps(&self, mesh: &TriMesh, offset: usize) -> [Option<f64>; 2] {
        self.flanks
            .each_ref()
            .map(|f| f.as_ref()?.measure(mesh, offset).map(|v| v.0))
    }

    pub(in crate::api) fn local_samples(
        &self,
        mesh: &TriMesh,
        offset: usize,
        slot: usize,
    ) -> Vec<f32> {
        let Some((min, values)) = self
            .flanks
            .get(slot)
            .and_then(Option::as_ref)
            .and_then(|f| f.measure(mesh, offset))
        else {
            return vec![];
        };
        std::iter::once(min)
            .chain(values)
            .map(|d| d as f32)
            .collect()
    }
}

#[wasm_bindgen]
impl MarginTracerHandle {
    /// Face indices are relative to the exact patch given to this tracer,
    /// not the full jaw. Slot 0 is mesial and slot 1 is distal.
    pub fn local_face_ids(&self, slot: usize) -> Vec<u32> {
        let rx = &self.prescription;
        if !rx.local {
            return vec![];
        }
        rx.flanks
            .get(slot)
            .and_then(Option::as_ref)
            .map_or_else(Vec::new, |f| f.ids.clone())
    }

    /// Distinguish missing coverage from a measured gap. A supported local
    /// surface still does not certify segmentation of an entire tooth.
    pub fn local_flanks(&self) -> String {
        let rx = &self.prescription;
        if !rx.local {
            return "[]".to_owned();
        }
        let sides = ["mesial", "distal"].map(|side| {
            let slot = usize::from(side == "distal");
            let data = rx.flanks[slot].as_ref();
            let (confidence, reason) = match data {
                None if rx.patch_axis.is_none() => ("unavailable", "缺少明确的牙弓切线及邻面样本"),
                None => ("unavailable", "该侧无朝向预备体的连续扫描面"),
                Some(f) => match f.issue {
                    Some(reason) => ("limited", reason),
                    None => ("supported", "原始牙弓连通邻面，仅在开放边界内侧估测接触"),
                },
            };
            serde_json::json!({
                "side":side, "source":"local_scan", "confidence":confidence, "reason":reason,
                "faces":data.map_or(0,|f| f.ids.len()),
                "vertices":rx.local_surface(slot).map_or(0,TriMesh::vertex_count),
                "area":data.map_or(0.,|f| f.area),
            })
        });
        serde_json::Value::from(sides.to_vec()).to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn panel(patch: &mut TriMesh, x: f64, y: f64, toward: bool) {
        let start = patch.vertex_count() as u32;
        for row in 0..=12 {
            for col in 0..=12 {
                patch.positions.push(DVec3::new(
                    x,
                    y - 1.5 + col as f64 * 0.25,
                    0.5 + row as f64 * 0.25,
                ));
                if row == 0 || col == 0 {
                    continue;
                }
                let i = start + row * 13 + col;
                let mut pair = [[i - 14, i - 13, i], [i - 14, i, i - 1]];
                if (x > 0.) == toward {
                    for tri in &mut pair {
                        tri.swap(1, 2);
                    }
                }
                patch.triangles.extend(pair);
            }
        }
    }

    fn region(patch: &TriMesh) -> Neighbourhood {
        Neighbourhood {
            center: DVec3::ZERO,
            tangent: DVec3::X,
            samples: patch.positions.clone(),
            included: vec![true; patch.vertex_count()],
            high: 2.,
        }
    }

    #[test]
    fn labels_match_open_original_faces_and_ignore_back_facing_stump() {
        let mut patch = TriMesh::default();
        panel(&mut patch, -4., 0., true);
        panel(&mut patch, 2.5, 0., false);
        panel(&mut patch, 4., 0., true);
        let mut tracer = make_margin_tracer(&ImportedMesh::new(patch.clone(), None)).unwrap();
        assert_eq!(tracer.local_flanks(), "[]");
        tracer.prescription.local = true;
        tracer.prescription.flanks = extract(&patch, &region(&patch), DVec3::Z, DVec3::X, true);
        let report: serde_json::Value = serde_json::from_str(&tracer.local_flanks()).unwrap();
        for (slot, side) in ["mesial", "distal"].iter().enumerate() {
            assert_eq!(report[slot]["side"], *side);
            assert_eq!(report[slot]["confidence"], "supported");
            let ids = tracer.local_face_ids(slot);
            assert_eq!(ids.len(), 288);
            let surface = tracer.prescription.local_surface(slot).unwrap();
            assert!(!surface.is_closed());
            assert_eq!(surface.connected_components().len(), 1);
            for (i, id) in ids.iter().enumerate() {
                assert_eq!(surface.triangle(i), patch.triangle(*id as usize));
                assert_eq!(surface.triangle(i)[0].x, if slot == 0 { 4. } else { -4. });
            }
        }
        assert!(tracer.local_face_ids(2).is_empty());
    }

    #[test]
    fn quadrant_mirroring_does_not_swap_neighbours_or_erase_unknown_obstacles() {
        let mut patch = TriMesh::default();
        panel(&mut patch, -4., 0., true);
        panel(&mut patch, 4., 0., true);
        for p in &mut patch.positions {
            *p = DVec3::new(-p.y, p.x, p.z);
        }
        let inner = InnerSurface {
            mesh: TriMesh::new(
                vec![
                    DVec3::new(-1.5, -1.5, 0.),
                    DVec3::new(1.5, -1.5, 0.),
                    DVec3::new(1.5, 1.5, 0.),
                    DVec3::new(-1.5, 1.5, 0.),
                    DVec3::Z * 3.,
                ],
                vec![[0, 4, 1], [1, 4, 2], [2, 4, 3], [3, 4, 0]],
            ),
            boundary: vec![0, 1, 2, 3],
            target_gaps: vec![0.; 5],
            axis: DVec3::Z,
        };
        let mut arch = vec![DVec3::Y * 22.; 120];
        arch.extend([DVec3::new(-23., -25., 0.), DVec3::new(23., 25., 0.)]);
        let mut rx = Prescription {
            local: true,
            scans: [None, None, Some(TriMesh::new(arch, vec![]))],
            ..Default::default()
        };
        for quadrant in 1..=4 {
            let fdi = Fdi::new(10 * quadrant + 6).unwrap();
            rx.set_local_frame(&patch, &inner, fdi);
            assert_eq!(rx.patch_axis.unwrap().y < 0., quadrant % 2 == 0);
            for slot in 0..2 {
                let side = rx.flanks[slot].as_ref().unwrap();
                assert!(side.issue.is_none());
                assert!(
                    side.mesh
                        .positions
                        .iter()
                        .all(|p| (p.y > 0.) == (slot == 0))
                );
            }
        }
        let kept = rx.shoulder.clone();
        rx.scans[2] = None;
        rx.set_local_frame(&patch, &inner, Fdi::new(16).unwrap());
        assert_eq!(kept, rx.shoulder);
        assert_eq!(rx.local_gaps(&patch, 0), [None, None]);
        rx.set_local_frame(&TriMesh::default(), &inner, Fdi::new(16).unwrap());
        assert!(rx.flanks.iter().all(Option::is_none));
    }

    #[test]
    fn measures_only_interior_and_follows_the_edited_shell() {
        let mut patch = TriMesh::default();
        panel(&mut patch, 4., 0., true);
        let rx = Prescription {
            local: true,
            flanks: extract(&patch, &region(&patch), DVec3::Z, DVec3::X, true),
            ..Default::default()
        };
        let mut edit = TriMesh::new(
            vec![
                DVec3::new(4.5, 0., 2.), // protected inner point
                DVec3::new(3.85, 0.01, 2.05),
                DVec3::new(3.85, 0.02, 2.25),
                DVec3::new(3.85, 0.25, 2.05),
                DVec3::new(4.8, 1.48, 2.), // cut edge of the open patch
                DVec3::new(-4., 0., 2.),
            ],
            vec![[0, 1, 2], [1, 2, 3]],
        );
        let a = rx.local_samples(&edit, 1, 0);
        assert_eq!(a.len(), edit.vertex_count());
        assert!((a[0] - 0.15).abs() < 1e-6 && a[4].is_nan() && a[5].is_nan());
        edit.positions[1].x = 4.04;
        let b = rx.local_samples(&edit, 1, 0);
        assert!((b[0] + 0.04).abs() < 1e-6);
        assert_eq!(b[0], rx.local_gaps(&edit, 1)[0].unwrap() as f32);
        assert!(rx.local_samples(&edit, 1, 1).is_empty());
        assert!(rx.local_samples(&edit, edit.vertex_count(), 0).is_empty());
    }

    #[test]
    fn ambiguous_direction_low_tissue_and_disconnected_candidates_are_not_signed() {
        let mut patch = TriMesh::default();
        panel(&mut patch, 4., 0., true);
        let mut n = region(&patch);
        for reliable in [false, true] {
            if reliable {
                n.high = 3.45;
            }
            let flank = extract(&patch, &n, DVec3::Z, DVec3::X, reliable)[0]
                .take()
                .unwrap();
            assert!(flank.issue.is_some());
            assert!(flank.measure(&patch, 0).is_none());
        }
        panel(&mut patch, 4., 3.05, true);
        let flank = extract(&patch, &region(&patch), DVec3::Z, DVec3::X, true)[0]
            .take()
            .unwrap();
        assert!(flank.issue.unwrap().contains("不连通"));
        assert_eq!(flank.ids.len(), 288);
    }

    #[test]
    fn candidate_scoring_keeps_each_measured_side() {
        let score = |sides| Score {
            sides,
            gap: None,
            proximal: None,
            total: 0.,
        };
        let before = score([Some(-0.08), Some(-0.04)]);
        assert!(score([Some(-0.06), Some(-0.04)]).preserves_flanks(before, -0.04));
        assert!(!score([Some(-0.04), Some(-0.06)]).preserves_flanks(before, -0.04));
        assert!(!score([None, Some(-0.04)]).preserves_flanks(before, -0.04));
    }
}
