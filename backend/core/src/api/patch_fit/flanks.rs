//! Local proximal measurements use a connected set of original *open* scan
//! triangles. No projected cap, synthetic wall or inside/outside assumption.
use super::*;
use crate::api::constraint_fit::crossing_faces;

#[derive(Clone)]
pub(in crate::api) struct LocalFlank {
    ids: Vec<u32>,
    mesh: TriMesh,
    bvh: Bvh,
    border: Vec<bool>,
    inward: DVec3,
    max_inward: f64,
    area: f64,
    issue: Option<&'static str>,
    status: &'static str,
    high_ratio: f64,
    // All rejected candidate components remain in the collision audit. They
    // are obstacles, not signed or identified teeth.
    other: Option<(TriMesh, Bvh)>,
}

// Segment on the dual graph of the original scan. Do not flood across a
// sharp concave seam (interproximal valley, gingival fold). Convex cusp
// edges stay connected. Prefer the region supported above the preparation.
fn connected_flank(
    raw: &TriMesh,
    part: &[u32],
    n: &Neighbourhood,
    axis: DVec3,
    inward: DVec3,
) -> (Vec<u32>, f64) {
    let mut marked = vec![false; raw.triangle_count()];
    let mut adj = vec![Vec::new(); raw.triangle_count()];
    let mut faces = vec![(DVec3::ZERO, DVec3::ZERO, 0.); raw.triangle_count()];
    for &id in part {
        let i = id as usize;
        let [a, b, c] = raw.triangle(i);
        let cross = raw.triangle_cross(i);
        faces[i] = (
            (a + b + c) / 3.,
            cross.normalize_or_zero(),
            cross.dot(inward) * 0.5,
        );
        marked[i] = true;
    }
    let mut split = false;
    for pair in raw.edge_map().values() {
        if pair.len() != 2 {
            continue;
        }
        let (i, j) = (pair[0] as usize, pair[1] as usize);
        if !marked[i] || !marked[j] {
            continue;
        }
        let ((p, a, _), (q, b, _)) = (faces[i], faces[j]);
        if a.dot(b) < 0.5 && (q - p).dot(a - b) > 0. {
            split = true;
            continue;
        }
        adj[i].push(j);
        adj[j].push(i);
    }
    if !split {
        return (part.to_vec(), 0.);
    }
    // A cut must not "repair" an originally unsupported measurement by
    // discarding an inconsistent edge or most of the low samples.
    let original = raw.extract_triangles(part);
    let high_count = original
        .positions
        .iter()
        .filter(|&&p| (p - n.center).dot(axis) >= n.high)
        .count();
    if high_count * 10 < original.vertex_count() || !original.is_consistently_oriented() {
        return (part.to_vec(), 0.);
    }
    let mut regions = Vec::new();
    for &id in part {
        let i = id as usize;
        if !marked[i] {
            continue;
        }
        let mut stack = vec![i];
        marked[i] = false;
        let mut ids = vec![];
        let (mut high, mut area) = (0., 0.);
        while let Some(k) = stack.pop() {
            ids.push(k as u32);
            let (p, _, w) = faces[k];
            area += w;
            if (p - n.center).dot(axis) >= n.high {
                high += w
            }
            for &j in &adj[k] {
                if marked[j] {
                    stack.push(j);
                    marked[j] = false;
                }
            }
        }
        regions.push((high, area, ids));
    }
    regions.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| b.1.total_cmp(&a.1)));
    let mut best = regions.remove(0).2;
    best.sort_unstable();
    let competing = regions
        .iter()
        .filter(|(high, area, _)| *high >= 0.1 * area)
        .map(|r| r.1)
        .fold(0., f64::max);
    (best, competing)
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
        let (part, competing) = connected_flank(&raw, part, n, axis, inward);
        let mut keep = vec![false; ids.len()];
        let ids: Vec<_> = part
            .iter()
            .map(|&i| {
                keep[i as usize] = true;
                ids[i as usize]
            })
            .collect();
        let remaining = keep
            .iter()
            .enumerate()
            .filter_map(|(i, &v)| (!v).then_some(i as u32))
            .collect::<Vec<_>>();
        let other = (!remaining.is_empty()).then(|| {
            let extra = raw.extract_triangles(&remaining);
            let bvh = Bvh::build(&extra);
            (extra, bvh)
        });
        let mesh = patch.extract_triangles(&ids);
        let selected = projected(&part);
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
        let (status, issue) = if !oriented {
            ("ambiguous", Some("牙弓方向证据不足，近远中仅为推测"))
        } else if ids.len() < 12
            || selected < 0.5
            || span(axis) < 0.6
            || span(axis.cross(inward)) < 0.6
            || border.iter().filter(|&&b| !b).count() < 3
        {
            ("low_support", Some("有效邻面覆盖不足"))
        } else if !mesh.is_consistently_oriented() {
            ("ambiguous", Some("分片边不可定向或非流形"))
        } else if high < 0.10 * support || high_count * 10 < mesh.vertex_count() {
            (
                "low_support",
                Some("高位邻面覆盖不足，可能为牙龈或末端缺少扫描，无法确定邻牙"),
            )
        } else if competing >= 0.35 * selected
            || parts.get(1).is_some_and(|alt| alt.0 >= 0.35 * selected)
        {
            ("multiple", Some("多处不连通邻面，无法唯一定位"))
        } else {
            ("ok", None)
        };
        let bvh = Bvh::build(&mesh);
        let max_inward = mesh
            .positions
            .iter()
            .map(|p| p.dot(inward))
            .fold(f64::NEG_INFINITY, f64::max);
        Some(LocalFlank {
            ids,
            mesh,
            bvh,
            border,
            inward,
            max_inward,
            area,
            issue,
            status,
            high_ratio: high / selected.max(f64::EPSILON),
            other,
        })
    })
}

// Only estimate local contact. Beyond the fitting influence band a clipped
// arch surface is not a reliable proxy for the rest of the adjacent tooth.
const BAND: f64 = 1.5;

impl LocalFlank {
    // A supplied FDI segment already identifies the candidate surface. The
    // same conservative point, face and ray tests below apply to both paths.
    pub(in crate::api) fn imported(mesh: TriMesh, inward: DVec3) -> Option<Self> {
        let inward = inward.try_normalize()?;
        if mesh.is_empty() || mesh.positions.iter().any(|p| !p.is_finite()) {
            return None;
        }
        let mut border = vec![false; mesh.vertex_count()];
        for ([a, b], adjacent) in mesh.edge_map() {
            // A non-manifold edge, winding conflict, unsupported opening or
            // long scan bridge invalidates local signs, not collision tests.
            let forward = |id: u32| {
                let t = mesh.triangles[id as usize];
                (0..3).any(|i| t[i] == a && t[(i + 1) % 3] == b)
            };
            if adjacent.len() != 2
                || forward(adjacent[0]) == forward(adjacent[1])
                || mesh.positions[a as usize].distance(mesh.positions[b as usize]) > 1.
            {
                border[a as usize] = true;
                border[b as usize] = true;
            }
        }
        let max_inward = mesh
            .positions
            .iter()
            .map(|p| p.dot(inward))
            .fold(f64::NEG_INFINITY, f64::max);
        let area = mesh.surface_area();
        let bvh = Bvh::build(&mesh);
        Some(Self {
            ids: vec![],
            mesh,
            bvh,
            border,
            inward,
            max_inward,
            area,
            issue: None,
            status: "segment",
            high_ratio: 0.,
            other: None,
        })
    }

    pub(in crate::api) fn imported_samples(&self, mesh: &TriMesh, offset: usize) -> Vec<f32> {
        let crossings = self.crossings(mesh, offset).0;
        let (min, samples) = self.measure(mesh, offset).unwrap_or((f64::NAN, Vec::new()));
        [min as f32, self.area as f32, crossings as f32, BAND as f32]
            .into_iter()
            .chain(samples.into_iter().map(|x| x as f32))
            .collect()
    }

    pub(super) fn normal_at_contact(&self, p: DVec3) -> Option<DVec3> {
        if self.issue.is_some() {
            return None;
        }
        let hit = self.bvh.closest_point(&self.mesh, p)?;
        let i = hit.triangle as usize;
        self.signed(p, i, hit.point, hit.distance)?;
        Some(self.mesh.triangle_cross(i).normalize_or_zero())
    }

    // Projection onto the unit arch tangent is a conservative lower bound
    // on unsigned distance. Beyond the near side of the slab, the return
    // ray also moves strictly away from every candidate triangle. Never
    // apply this shortcut to the back side: deep overlaps need a ray test.
    fn near_bound(&self, p: DVec3) -> f64 {
        p.dot(self.inward) - self.max_inward - 1e-9
    }

    // Keep an unsigned bound even where the sign is unsupported. This lets
    // the sampling pass skip distant faces without treating NaN as clearance.
    fn probe(&self, p: DVec3) -> (f64, f64) {
        let lower = self.near_bound(p);
        if lower > BAND {
            return (lower, f64::NAN);
        }
        let Some(hit) = self.bvh.closest_point(&self.mesh, p) else {
            return (f64::INFINITY, f64::NAN);
        };
        let d = hit.distance;
        (
            d,
            self.signed(p, hit.triangle as usize, hit.point, d)
                .unwrap_or(f64::NAN),
        )
    }

    fn signed(&self, p: DVec3, i: usize, q: DVec3, d: f64) -> Option<f64> {
        let n = self.mesh.triangle_cross(i).normalize_or_zero();
        let dot = (p - q).dot(n);
        if (d > BAND && dot >= 0.)
            || self.mesh.triangles[i]
                .iter()
                .any(|&v| self.border[v as usize])
            || n.dot(self.inward) < 0.25
            || dot.abs() < 0.65 * d
        {
            return None;
        }
        // An open surface has no signed volume. A negative *local*
        // normal separation also needs a crossing back toward the stump.
        if d > 1e-8
            && dot < 0.
            && !self
                .bvh
                .raycast(&self.mesh, p, self.inward)
                .is_some_and(|h| {
                    h.t <= 4. * d + 0.05
                        && (d <= BAND
                            || self.mesh.triangles[h.triangle as usize]
                                .iter()
                                .all(|&v| !self.border[v as usize]))
                })
        {
            return None;
        }
        Some(d.copysign(dot))
    }

    // Count outer and seam faces once. A face touching any unclassified scan
    // triangle remains unclassified, even if it also meets a supported one.
    fn crossings(&self, crown: &TriMesh, offset: usize) -> (usize, usize) {
        let selected = crossing_faces(crown, offset, &self.mesh, &self.bvh);
        let extra = self.other.as_ref().map_or_else(Vec::new, |(mesh, bvh)| {
            crossing_faces(crown, offset, mesh, bvh)
        });
        // Both face lists are sorted in mesh order; no hash allocation.
        let mut j = 0;
        let mut unique = 0;
        for id in selected {
            while j < extra.len() && extra[j] < id {
                j += 1;
            }
            unique += usize::from(extra.get(j) != Some(&id));
        }
        if self.issue.is_some() {
            (0, unique + extra.len())
        } else {
            (unique, extra.len())
        }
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
        // Do not saturate the optimizer's comparison when both iterations
        // exceed the reporting band. The review marks those estimates.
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
        self.prescription.flank_info(None)
    }
}

#[wasm_bindgen]
impl CrownEditor {
    /// Use the two minima just obtained from contact_samples (NaN for an
    /// unavailable value). Intersections are recomputed against this revision,
    /// including candidates that lacked reliable evidence for a signed gap.
    pub fn local_flank_review(
        &self,
        tracer: &MarginTracerHandle,
        mesial: f64,
        distal: f64,
    ) -> String {
        let linked = self
            .shell
            .as_ref()
            .zip(tracer.crown_cache.as_ref())
            .is_some_and(|(shell, cache)| shell.inner.positions == cache.inner.mesh.positions);
        if !linked {
            return "[]".to_owned();
        }
        tracer
            .prescription
            .flank_info(Some((&self.mesh, self.outer_offset, [mesial, distal])))
    }
}

impl Prescription {
    fn flank_info(&self, current: Option<(&TriMesh, usize, [f64; 2])>) -> String {
        let rx = self;
        if !rx.local {
            return "[]".to_owned();
        }
        let sides = ["mesial", "distal"].map(|side| {
            let slot = usize::from(side == "distal");
            let data = rx.flanks[slot].as_ref();
            let (confidence, mut reason) = match data {
                None if rx.patch_axis.is_none() => ("unavailable", "缺少明确的牙弓切线及邻面样本"),
                None => ("unavailable", "该侧无朝向预备体的连续扫描面"),
                Some(f) => match f.issue {
                    Some(reason) => ("limited", reason),
                    None => ("supported", "原始牙弓连通邻面，仅在开放边界内侧估测接触"),
                },
            };
            let mut status = data.map_or("unavailable", |f| f.status);
            let crossings = current.and_then(|(crown, offset, _)| {
                data.map(|f| f.crossings(crown, offset))
            });
            if let Some((_, _, minima)) = current && status == "ok" {
                if !minima[slot].is_finite() {
                    status = "edge";
                    reason = "局部量程内缺少有效测点，无法确认开放边界处的间隙";
                } else if minima[slot] <= -BAND {
                    status = "over_range";
                    reason = "达到或超出局部量程，穿插深度仅为下界";
                }
            }
            serde_json::json!({
                "side":side, "source":"local_scan", "confidence":confidence, "reason":reason,
                "status":status, "overRange":status=="over_range", "limit":BAND,
                "crossings":crossings.map(|(a,b)|a+b),
                "selectedCrossings":crossings.map(|c|c.0),
                "unclassifiedCrossings":crossings.map(|c|c.1),
                "highRatio":data.map_or(0.,|f| f.high_ratio),
                "includedExtraFaces":data.and_then(|f| f.other.as_ref()).map_or(0,|(m,_)|m.triangle_count()),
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

    fn registered_panels() -> (TriMesh, InnerSurface, Prescription) {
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
        let rx = Prescription {
            local: true,
            scans: [None, None, Some(TriMesh::new(arch, vec![]))],
            ..Default::default()
        };
        (patch, inner, rx)
    }

    #[test]
    fn tooth_47_low_distal_tissue_remains_an_obstacle_without_a_signed_gap() {
        let (mut patch, inner, mut rx) = registered_panels();
        for p in &mut patch.positions {
            if p.y < 0. {
                p.z = 0.6 + (p.z - 0.5) * 0.35;
            }
        }
        rx.set_local_frame(&patch, &inner, Fdi::new(47).unwrap());
        let crown = TriMesh::new(
            vec![
                DVec3::new(-0.1, -4.2, 1.2),
                DVec3::new(0.1, -3.8, 1.2),
                DVec3::new(0., -3.8, 1.4),
                DVec3::new(0., 3.9, 2.2),
            ],
            vec![[0, 1, 2]],
        );
        let [mesial, distal] = rx.local_gaps(&crown, 0);
        assert!((mesial.unwrap() - 0.1).abs() < 1e-7);
        assert!(distal.is_none());
        assert!(rx.local_samples(&crown, 0, 1).is_empty());
        let info = serde_json::from_str::<serde_json::Value>(&rx.flank_info(Some((
            &crown,
            0,
            [mesial.unwrap(), f64::NAN],
        ))))
        .unwrap();
        assert_eq!(info[0]["status"], "ok");
        assert_eq!(info[1]["status"], "low_support");
        assert_eq!(info[1]["highRatio"], 0.);
        assert_eq!(info[1]["unclassifiedCrossings"], 1);
    }

    #[test]
    fn quadrant_mirroring_does_not_swap_neighbours_or_erase_unknown_obstacles() {
        let (patch, inner, mut rx) = registered_panels();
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
    fn over_range_is_a_lower_bound_and_crossings_follow_the_revision() {
        let mut patch = TriMesh::default();
        panel(&mut patch, 4., 0., true);
        let rx = Prescription {
            local: true,
            flanks: extract(&patch, &region(&patch), DVec3::Z, DVec3::X, true),
            ..Default::default()
        };
        let mut crown = TriMesh::new(
            vec![
                DVec3::new(6., 0., 2.),
                DVec3::new(3.7, 0.2, 2.),
                DVec3::new(3.7, 0., 2.2),
            ],
            vec![[0, 1, 2]],
        );
        assert_eq!(rx.local_gaps(&crown, 0), [Some(-2.), None]);
        let report = |m: &TriMesh| {
            let samples = rx.local_samples(m, 0, 0);
            serde_json::from_str::<serde_json::Value>(&rx.flank_info(Some((
                m,
                0,
                [samples[0] as f64, f64::NAN],
            ))))
            .unwrap()
        };
        assert_eq!(rx.local_samples(&crown, 0, 0)[0], -2.);
        let deep = report(&crown);
        assert_eq!(deep[0]["status"], "over_range");
        assert_eq!(deep[0]["crossings"], 1);
        assert_eq!(deep[0]["selectedCrossings"], 1);
        assert_eq!(deep[0]["unclassifiedCrossings"], 0);
        assert_eq!(deep[0]["limit"], 1.5);
        assert_eq!(deep[0]["overRange"], true);
        assert_eq!(deep[1]["status"], "unavailable");
        assert!(deep[1]["crossings"].is_null());
        crown.positions[0].x = 3.9;
        let cleared = report(&crown);
        assert_eq!(cleared[0]["crossings"], 0);
        assert_eq!(cleared[0]["status"], "ok");
        assert_eq!(cleared[0]["overRange"], false);
        let info = serde_json::from_str::<serde_json::Value>(&rx.flank_info(None)).unwrap();
        assert!(info[0]["crossings"].is_null());
    }

    #[test]
    fn a_concave_gingival_fold_is_excluded_from_sign_but_kept_for_collisions() {
        let mut patch = TriMesh::default();
        panel(&mut patch, 4., 0., true);
        for p in &mut patch.positions {
            if p.z < 1.5 {
                let t = 1.5 - p.z;
                p.x -= 0.94 * t;
                p.z = 1.5 - 0.32 * t;
            }
        }
        let crown = TriMesh::new(
            vec![
                DVec3::new(3.2, -0.1, 1.32),
                DVec3::new(3.2, 0.1, 1.32),
                DVec3::new(3.8, 0., 1.32),
            ],
            vec![[0, 1, 2]],
        );
        for oriented in [true, false] {
            let rx = Prescription {
                local: true,
                flanks: extract(&patch, &region(&patch), DVec3::Z, DVec3::X, oriented),
                ..Default::default()
            };
            let surface = rx.local_surface(0).unwrap();
            assert_eq!(surface.triangle_count(), 192);
            assert!(surface.positions.iter().all(|p| p.z >= 1.5));
            assert!(rx.local_samples(&crown, 0, 0).is_empty());
            let report = serde_json::from_str::<serde_json::Value>(&rx.flank_info(Some((
                &crown,
                0,
                [f64::NAN; 2],
            ))))
            .unwrap();
            assert_eq!(
                report[0]["status"],
                if oriented { "edge" } else { "ambiguous" }
            );
            assert_eq!(report[0]["includedExtraFaces"], 96);
            assert_eq!(report[0]["crossings"], 1);
            assert_eq!(report[0]["unclassifiedCrossings"], 1);
            assert_eq!(report[0]["selectedCrossings"], 0);
        }
    }

    #[test]
    fn convex_cusp_stays_connected_but_two_high_valley_walls_are_ambiguous() {
        for concave in [false, true] {
            let mut patch = TriMesh::default();
            panel(&mut patch, 4., 0., true);
            for p in &mut patch.positions {
                if p.y < 0. {
                    p.x += if concave { 0.92 * p.y } else { -0.92 * p.y };
                    p.y *= 0.4;
                }
            }
            let flank = extract(&patch, &region(&patch), DVec3::Z, DVec3::X, true)[0]
                .take()
                .unwrap();
            if concave {
                assert_eq!(flank.status, "multiple");
                assert_eq!(flank.ids.len(), 144);
                assert!(flank.measure(&patch, 0).is_none());
            } else {
                assert_eq!(flank.status, "ok");
                assert_eq!(flank.ids.len(), 288);
            }
        }
    }

    #[test]
    fn seam_vertex_contact_counts_and_overlapping_candidates_are_not_double_counted() {
        let mut patch = TriMesh::default();
        panel(&mut patch, 4., 0., true);
        let mut crown = TriMesh::new(
            vec![
                DVec3::new(4., 0., 2.),
                DVec3::new(3.8, 0.3, 2.),
                DVec3::new(3.9, 0., 2.4),
            ],
            vec![[0, 1, 2]],
        );
        let flank = extract(&patch, &region(&patch), DVec3::Z, DVec3::X, true)[0]
            .take()
            .unwrap();
        // A shared vertex belongs to independent scans, not a mesh neighbour.
        assert_eq!(flank.crossings(&crown, 1), (1, 0));
        assert_eq!(flank.crossings(&crown, 3), (0, 0));
        panel(&mut patch, 4.2, 0., true);
        let flank = extract(&patch, &region(&patch), DVec3::Z, DVec3::X, true)[0]
            .take()
            .unwrap();
        assert_eq!(flank.status, "multiple");
        crown.positions[0].x = 4.3;
        assert_eq!(flank.crossings(&crown, 1), (0, 1));
    }

    #[test]
    fn candidate_scoring_keeps_each_measured_side() {
        let score = |sides| Score {
            sides,
            gap: None,
            opposing: None,
            proximal: None,
            total: 0.,
        };
        let before = score([Some(-0.08), Some(-0.04)]);
        assert!(score([Some(-0.06), Some(-0.04)]).preserves_flanks(before, -0.04));
        assert!(!score([Some(-0.04), Some(-0.06)]).preserves_flanks(before, -0.04));
        assert!(!score([None, Some(-0.04)]).preserves_flanks(before, -0.04));
    }
}
