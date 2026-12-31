//! Joint constraints for continuous scans.

#[cfg(test)]
mod tests {
    use super::*;
    fn face(points: [DVec3; 3]) -> TriMesh {
        TriMesh::new(points.to_vec(), vec![[0, 1, 2]])
    }

    #[test]
    fn axial_gap_cannot_hide_a_shorter_oblique_three_dimensional_gap() {
        let p = |x: f64, y: f64| DVec3::new(x, y, 1. + x);
        let scan = face([p(-3., -3.), p(0., 4.), p(3., -3.)]);
        let bvh = Bvh::build(&scan);
        let crown = face([DVec3::ZERO, 0.1 * DVec3::X, 0.1 * DVec3::Y]);
        let r = opposition(&crown, 0, &scan, &bvh, DVec3::Z, -4., 0.8);
        assert_eq!(r.coverage, 3);
        assert_eq!(r.crossings, 0);
        assert!((r.axial.unwrap() - 1.).abs() < 1e-8);
        assert!((r.signed.unwrap() - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-8);
        assert!(
            !Opposition {
                signed: Some(0.6),
                axial: Some(1.1),
                ..r
            }
            .allows(r, 0.8)
        );
        assert!(!Opposition { crossings: 1, ..r }.allows(r, 0.8));
        assert!(!Opposition { coverage: 0, ..r }.allows(r, 0.8));
        assert!(!Opposition { signed: None, ..r }.allows(r, 0.8));
        assert!(
            Opposition {
                signed: Some(0.8),
                ..r
            }
            .allows(r, 0.8)
        );
    }

    #[test]
    fn interior_crossing_without_any_axial_hits_and_independent_seam_contact() {
        let crown = face([DVec3::ZERO, DVec3::X, DVec3::Y]);
        let tip = DVec3::new(0.279, 0.279, 0.);
        let scan = face([tip - DVec3::Z, tip + DVec3::Z, tip + 0.001 * DVec3::X]);
        let bvh = Bvh::build(&scan);
        let r = opposition(&crown, 0, &scan, &bvh, DVec3::Z, -2., 0.32);
        assert_eq!(r.axial, None);
        assert_eq!(r.crossings, 1);
        assert_eq!(crossing_faces(&crown, 2, &scan, &bvh), [0]);
        assert!(crossing_faces(&crown, 3, &scan, &bvh).is_empty());
        let touching = face([DVec3::ZERO, -DVec3::X, -DVec3::Y]);
        assert_eq!(
            crossing_faces(&crown, 0, &touching, &Bvh::build(&touching)),
            [0]
        );
        let clear = face([DVec3::Z, DVec3::Z + DVec3::X, DVec3::Z + DVec3::Y]);
        assert!(crossing_faces(&crown, 0, &clear, &Bvh::build(&clear)).is_empty());
    }
}
use super::*;

/// Independently test the opposing surface. A successful Z projection alone
/// does not protect the slopes of cusps, nor can sampled minima prove that
/// a thin scan triangle does not cross the interior of an outer face.
#[derive(Debug, Clone, Copy)]
pub(super) struct Opposition {
    pub(super) axial: Option<f64>,
    pub(super) signed: Option<f64>,
    pub(super) crossings: usize,
    pub(super) coverage: usize,
    pub(super) rms: f64,
}
impl Opposition {
    pub(super) fn allows(self, prior: Self, target: f64) -> bool {
        // A previous violation cannot be traded for a deeper one on another
        // surface. The number of crossing faces depends on triangulation,
        // so use zero vs. nonzero, not a comparison of face counts.
        let preserves = |before: Option<f64>, after: Option<f64>| {
            before
                .is_none_or(|b| after.is_some_and(|a| a.is_finite() && a >= b.min(target - 0.0005)))
        };
        (prior.crossings > 0 || self.crossings == 0)
            && (prior.coverage == 0 || self.coverage > 0)
            && preserves(prior.signed, self.signed)
            && preserves(prior.axial, self.axial)
    }
}

pub(super) fn opposition(
    crown: &TriMesh,
    offset: usize,
    opp: &TriMesh,
    bvh: &Bvh,
    dir: DVec3,
    plane: f64,
    clearance: f64,
) -> Opposition {
    let mut axial: Option<f64> = None;
    let mut coverage = 0;
    let mut overlap = 0.;
    for &p in &crown.positions[offset..] {
        let back = p.dot(dir) - plane;
        if let Some(hit) = bvh.raycast(opp, p - dir * back, dir) {
            let d = hit.t - back;
            axial = Some(axial.map_or(d, |v| v.min(d)));
            coverage += 1;
            overlap += (clearance - d).max(0.).powi(2);
        }
    }
    let signed = contact_field(crown, offset, opp, bvh).map(|f| f.0);
    let crossings = crossing_faces(crown, offset, opp, bvh).len();
    Opposition {
        axial,
        signed,
        coverage,
        crossings,
        rms: (overlap / (crown.vertex_count() - offset).max(1) as f64).sqrt(),
    }
}

// Both the fit and the active editor use identical surface samples. Signs on
// open meshes are local normal estimates, not a watertight inside/outside test.
pub(super) fn contact_field(
    mesh: &TriMesh,
    offset: usize,
    scan: &TriMesh,
    bvh: &Bvh,
) -> Option<(f64, Vec<f64>)> {
    let ids: Vec<_> = (offset as u32..mesh.positions.len() as u32).collect();
    let values = dentcraft_design::signed_distance_map(mesh, &ids, scan, bvh);
    if values.is_empty() || values.iter().any(|v| !v.is_finite()) {
        return None;
    }
    let mut min = values.iter().copied().fold(f64::INFINITY, f64::min);
    for tri in &mesh.triangles {
        if tri.iter().any(|&v| (v as usize) < offset) {
            continue;
        }
        let p = tri.map(|v| mesh.positions[v as usize]);
        let edge = (0..3)
            .map(|i| p[i].distance(p[(i + 1) % 3]))
            .fold(0., f64::max);
        if tri
            .iter()
            .any(|&v| values[v as usize - offset] - edge > min)
        {
            continue;
        }
        for w in dentcraft_design::crown::face_samples(p) {
            if w.contains(&1.) {
                continue;
            }
            let q = p[0] * w[0] + p[1] * w[1] + p[2] * w[2];
            if let Some(h) = bvh.closest_point(scan, q) {
                let dot = (q - h.point).dot(scan.triangle_cross(h.triangle as usize));
                min = min.min(if dot < 0. { -h.distance } else { h.distance });
            }
        }
    }
    Some((min, values))
}

pub(super) fn crossing_faces(
    crown: &TriMesh,
    offset: usize,
    scan: &TriMesh,
    bvh: &Bvh,
) -> Vec<u32> {
    use crate::intersections::{bounds, collision, overlaps};
    let mut faces = Vec::new();
    for (i, tri) in crown.triangles.iter().enumerate() {
        // Include mixed seam faces. Two independent meshes must not use the
        // self-collision exemption for indexed neighbours.
        if tri.iter().all(|&v| (v as usize) < offset) {
            continue;
        }
        let p = crown.triangle(i);
        let bb = bounds(p);
        bvh.visit_aabb(&bb, |j| {
            let q = scan.triangle(j as usize);
            if overlaps(bb, bounds(q)) && (collision(p, q) || p.iter().any(|v| q.contains(v))) {
                faces.push(i as u32);
                return true;
            }
            false
        });
    }
    faces
}

#[wasm_bindgen]
impl CrownEditor {
    /// A count of crossing crown faces, not a penetration depth. No value
    /// means that the current crown has no linked, registered antagonist.
    pub fn antagonist_crossings(&self, tracer: &MarginTracerHandle) -> Option<u32> {
        if self.shell.as_ref()?.inner.positions != tracer.crown_cache.as_ref()?.inner.mesh.positions
        {
            return None;
        }
        let rx = &tracer.prescription;
        Some(
            crossing_faces(
                &self.mesh,
                self.outer_offset,
                rx.scans[2].as_ref()?,
                rx.scan_bvh(2)?,
            )
            .len() as u32,
        )
    }
}

#[cfg(test)]
#[test]
#[ignore = "local paired scans, POINT and AXIS are supplied by the operator"]
fn local_arch_probe47() {
    use std::{env, fs};
    let jaw = |suffix: &str| {
        let path = fs::read_dir(env::var("AIBO_PAIR").unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .find(|f| f.file_name().to_string_lossy().ends_with(suffix))
            .unwrap()
            .path();
        open_mesh(&fs::read(path).unwrap(), "ply").unwrap()
    };
    let get = |key: &str| {
        DVec3::from_slice(
            &env::var(key)
                .unwrap()
                .split(',')
                .map(|x| x.parse::<f64>().unwrap())
                .collect::<Vec<_>>(),
        )
    };
    let axis = get("AXIS");
    let seed = get("POINT") + axis * 2.5;
    let lower = jaw("LowerJaw.ply");
    let upper = jaw("UpperJaw.ply");
    let ids = lower.patch_faces(seed.x, seed.y, seed.z, 9.).unwrap();
    let patch = lower.extract_patch(&ids).unwrap();
    let mut t = make_margin_tracer(&patch).unwrap();
    let m = t
        .propose_margin(seed.x, seed.y, seed.z, axis.x, axis.y, axis.z)
        .unwrap();
    t.set_profile(0.03, 0.5, 0.2, 60., -0.08, 0.32).unwrap();
    t.set_manufacturing(true, Some(0.5), 0.5, 0.5, None)
        .unwrap();
    t.set_local_scan(true);
    t.set_contact_scan(2, &upper).unwrap();
    let result = t
        .design_crown(
            m.native_points().iter().map(|&v| v as f32 as f64).collect(),
            47,
            0.07,
            1.3,
            0.5,
            0.5,
            0.08,
        )
        .unwrap();
    let e = t.fitted_editor().unwrap();
    let gaps = [0, 1, 2].map(|i| e.contact_samples(&t, i).first().copied());
    let shadow = e.current_shadow(&t);
    println!(
        "CLOSED={} REPORT={} local={} samples={:?} fixed={:?} self_intersection={:?}",
        result.crown_closed(),
        t.contact_report(),
        e.local_flank_review(
            &t,
            gaps[0].unwrap_or(f32::NAN) as f64,
            gaps[1].unwrap_or(f32::NAN) as f64
        ),
        gaps,
        shadow.get(7),
        e.self_intersection()
    );
    assert!(result.crown_closed());
    assert!(e.self_intersection().is_empty());
    assert_eq!(e.antagonist_crossings(&t), Some(0));
    assert!(gaps[2].is_some_and(|v| v >= 0.32 - 0.0005));
    assert!(gaps[0].is_some_and(|v| (v + 0.08).abs() < 0.0005));
    assert!(
        gaps[1].is_none(),
        "low support must not be mistaken for a measured neighbour"
    );
}
