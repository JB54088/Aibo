//! Self-intersection checks for indexed crowns, including unwelded STL seams.
//! Inputs have passed index, finite-position and triangle-area validation.
//! Results are face indices in the original mesh, never BVH or patch indices.

use dentcraft_mesh::{Aabb, Bvh, TriMesh};
use glam::DVec3;

type Triangle = [DVec3; 3];

pub(crate) fn bounds([a, b, c]: Triangle) -> Aabb {
    Aabb {
        min: a.min(b).min(c),
        max: a.max(b).max(c),
    }
}

pub(crate) fn overlaps(a: Aabb, b: Aabb) -> bool {
    a.min.cmple(b.max).all() && b.min.cmple(a.max).all()
}

fn edges([a, b, c]: Triangle) -> Triangle {
    [b - a, c - b, a - c]
}

// Separating-axis test. A segment [p, q, p] is also valid, and serves as
// the reference for the specialised common-corner path below.
// Edge cross products cover skew edges. In-plane edge normals are essential
// for coplanar faces, where all nonzero edge cross products are parallel.
fn intersects(a: Triangle, b: Triangle, eps: f64) -> bool {
    let ea = edges(a);
    let eb = edges(b);
    let na = ea[0].cross(-ea[2]);
    let nb = eb[0].cross(-eb[2]);
    let separated = |axis: DVec3| {
        let pa = DVec3::from_array(a.map(|p| p.dot(axis)));
        let pb = DVec3::from_array(b.map(|p| p.dot(axis)));
        let gap = (pa.min_element() - pb.max_element()).max(pb.min_element() - pa.max_element());
        gap > eps * axis.abs().element_sum()
    };
    if separated(na) || separated(nb) {
        return false;
    }
    for u in ea {
        for v in eb {
            if separated(u.cross(v)) {
                return false;
            }
        }
    }
    // a is always a triangle. Its normal also supplies a projection plane
    // for a segment lying on that triangle.
    !ea.into_iter().chain(eb).any(|e| separated(na.cross(e)))
}

// Most adjacent face pairs in a brush patch share exactly one vertex.
// For [p,q,p], the second normal is zero and the edge directions are
// (q-p), -(q-p), 0. SAT is unchanged by negating an axis. Test each
// nonzero candidate only once and project the two endpoints directly.
// Try the in-plane axes first for coplanar, fan-shaped neighbourhoods.
#[inline]
fn intersects_edge(a: Triangle, p: DVec3, q: DVec3, eps: f64) -> bool {
    let ea = edges(a);
    let na = ea[0].cross(-ea[2]);
    let e = q - p;
    let separated = |axis: DVec3| {
        let pa = DVec3::from_array(a.map(|v| v.dot(axis)));
        let left = p.dot(axis);
        let right = q.dot(axis);
        let gap = (pa.min_element() - left.max(right))
            .max(left.min(right) - pa.max_element());
        gap > eps * axis.abs().element_sum()
    };
    if separated(na) || separated(na.cross(e)) {
        return false;
    }
    for u in ea {
        if separated(na.cross(u)) || separated(u.cross(e)) {
            return false;
        }
    }
    true
}

pub(crate) fn collision(a: Triangle, b: Triangle) -> bool {
    // Match equal positions as well as indices for STL triangle soups. Never
    // weld *nearby* vertices; a narrow gap may be intentional.
    let mut shared = 0;
    let mut common = (0, 0);
    let mut free_a = 0;
    for (i, &p) in a.iter().enumerate() {
        if let Some(j) = b.iter().position(|&q| q == p) {
            shared += 1;
            common = (i, j);
        } else {
            free_a = i;
        }
    }
    let origin = a[0];
    let a = a.map(|p| p - origin);
    let b = b.map(|p| p - origin);
    let scale = a
        .into_iter()
        .chain(b)
        .map(|p| p.abs().max_element())
        .fold(0., f64::max);
    let eps = 64. * f64::EPSILON * scale;
    match shared {
        0 => intersects(a, b, eps),
        1 => {
            // Both triangles are convex. Any intersection extending beyond
            // their common vertex must reach at least one opposite edge.
            let (i, j) = common;
            intersects_edge(a, b[(j + 1) % 3], b[(j + 2) % 3], eps)
                || intersects_edge(b, a[(i + 1) % 3], a[(i + 2) % 3], eps)
        }
        2 => {
            // A legal common edge becomes a collision only if the faces
            // are coplanar and their two free corners lie on the same side.
            let p = a[(free_a + 1) % 3];
            let edge = a[(free_a + 2) % 3] - p;
            let Some(&free) = b.iter().find(|q| !a.contains(q)) else {
                return true; // invalid duplicate corner on an already shared edge
            };
            let other = free - p;
            let n = edge.cross(a[free_a] - p);
            n.dot(other).abs() <= eps * n.abs().element_sum() && n.dot(edge.cross(other)) > 0.
        }
        _ => true, // duplicate, including reversed winding
    }
}

// The indexed mesh contains every face for a final check, or only faces
// incident to edited vertices during sculpting. Both use the same positions.
fn first_pair(
    faces: &[[u32; 3]],
    indexed: &TriMesh,
    patch: Option<(&[u32], Aabb)>,
) -> Option<[u32; 2]> {
    let tree = Bvh::build(indexed);
    let mut next = 0;
    for (i, face) in faces.iter().enumerate() {
        let i = i as u32;
        let a = face.map(|v| indexed.positions[v as usize]);
        let region = bounds(a);
        let in_tree = if let Some((ids, active)) = patch {
            // Sorted patch ids let us suppress duplicate pairs in O(1).
            let present = ids.get(next) == Some(&i);
            next += usize::from(present);
            if !overlaps(region, active) {
                continue;
            }
            present
        } else {
            true
        };
        let mut hit = None;
        tree.visit_aabb(&region, |slot| {
            let j = patch.map_or(slot, |(ids, _)| ids[slot as usize]);
            if in_tree && i >= j {
                return false;
            }
            let b = indexed.triangle(slot as usize);
            if overlaps(region, bounds(b)) && collision(a, b) {
                hit = Some([i.min(j), i.max(j)]);
                return true;
            }
            false
        });
        if hit.is_some() {
            return hit;
        }
    }
    None
}

pub(crate) fn first_intersection(mesh: &TriMesh) -> Option<[u32; 2]> {
    first_pair(&mesh.triangles, mesh, None)
}

/// Check the proposed *final* positions before committing an edit. Existing
/// defects between untouched faces do not block repair elsewhere on a scan.
pub(crate) fn first_new_intersection(
    mesh: &TriMesh,
    moved: &[(u32, DVec3, DVec3)],
) -> Option<[u32; 2]> {
    if moved.is_empty() {
        return None;
    }
    let mut trial = TriMesh::new(mesh.positions.clone(), Vec::new());
    let mut changed = vec![false; mesh.vertex_count()];
    for &(v, _, target) in moved {
        trial.positions[v as usize] = target;
        changed[v as usize] = target != mesh.positions[v as usize];
    }
    let mut ids = Vec::new();
    let mut active = Aabb {
        min: DVec3::INFINITY,
        max: DVec3::NEG_INFINITY,
    };
    for (i, &face) in mesh.triangles.iter().enumerate() {
        if face.iter().any(|&v| changed[v as usize]) {
            ids.push(i as u32);
            trial.triangles.push(face);
            let region = bounds(face.map(|v| trial.positions[v as usize]));
            active.min = active.min.min(region.min);
            active.max = active.max.max(region.max);
        }
    }
    if ids.is_empty() {
        return None;
    }
    first_pair(&mesh.triangles, &trial, Some((&ids, active)))
}

#[cfg(test)]
mod tests {
    use super::*;
    const BASE: Triangle = [DVec3::ZERO, DVec3::X, DVec3::Y];

    fn pair(a: Triangle, b: Triangle) -> TriMesh {
        TriMesh::new([a, b].concat(), vec![[0, 1, 2], [3, 4, 5]])
    }

    #[test]
    fn coplanar_edges_and_touching_vertices() {
        let [o, x, y] = BASE;
        // Distinct STL vertex ids, same positions.
        for b in [[x, o, -y], [x, o, DVec3::Z], [o, -x, -y], [x, y, x + y]] {
            assert_eq!(first_intersection(&pair(BASE, b)), None);
        }
        for b in [
            [x, o, y + x],
            [o, x + y, -x],
            [y, x, o],
            [x * 0.1, x * 0.4, y * 0.1],
            [x * 0.5, x * 0.6 - y, -y], // T junction
        ] {
            assert_eq!(first_intersection(&pair(BASE, b)), Some([0, 1]));
        }
        // Triangles with overlapping AABBs but separated in their common plane.
        let corner = (x + y) * 0.75;
        assert_eq!(
            first_intersection(&pair(BASE, [corner, corner + x, corner + y])),
            None
        );
    }

    #[test]
    fn edge_sat_matches_degenerate_triangle_at_seams_and_grazing_contacts() {
        let [o, x, y] = BASE;
        let z = DVec3::Z;
        for scale in [1e-6, 1., 1e5] {
            let mut a = BASE.map(|p| p * scale);
            let eps = 64. * f64::EPSILON * scale;
            for _ in 0..3 {
                a.rotate_left(1);
                for height in [-scale, -eps * 1.01, -eps, 0., eps, eps * 1.01, scale] {
                    for k in -36..=36 {
                        let t = k as f64 / 18.;
                        let p = (x * t + y * 0.25) * scale + z * height;
                        for v in [o, x, y, x + y, -x, (x + y) * 0.5, x + z] {
                            let q = v * scale;
                            let expected = intersects(a, [p, q, p], eps);
                            assert_eq!(intersects_edge(a, p, q, eps), expected);
                            assert_eq!(intersects_edge(a, q, p, eps), expected);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn shared_vertex_does_not_hide_crossing_opposite_edges() {
        let [o, x, y] = BASE;
        for sign in [1., -1.] {
            let p = (x + y) * (sign * 0.25);
            let b = [o, p + DVec3::Z, p - DVec3::Z];
            assert_eq!(collision(BASE, b), sign > 0.);
            assert_eq!(collision(b, BASE), sign > 0.);
        }
    }

    #[test]
    fn empty_mesh_and_duplicate_stl_corners_do_not_panic() {
        assert_eq!(first_intersection(&TriMesh::default()), None);
        let [o, x, _] = BASE;
        assert_eq!(first_intersection(&pair(BASE, [o, x, o])), Some([0, 1]));
    }

    #[test]
    fn bvh_patch_matches_full_check_for_large_and_small_deformations() {
        let mut mesh = TriMesh::uv_sphere(2., 32, 16);
        assert_eq!(first_intersection(&mesh), None);
        let top = mesh.positions[0];
        for z in [2.01, 1.8, -2.1, -3.] {
            let mut edited = mesh.clone();
            let q = DVec3::new(0.01, -0.02, z);
            edited.positions[0] = q;
            let local = first_new_intersection(&mesh, &[(0, top, q)]);
            assert_eq!(local.is_some(), z < -2.);
            assert_eq!(first_intersection(&edited).is_some(), local.is_some());
            mesh.triangles.reverse();
        }
    }

    #[test]
    fn skew_crossings_are_invariant_to_scale_translation_and_order() {
        let x = DVec3::X;
        let y = DVec3::Y;
        let z = DVec3::Z;
        let p = (x + y) / 4.;
        let cut = [p + z, p - z, x + y];
        for scale in [1e-6, 1., 1e5] {
            let transform = |t: Triangle| t.map(|v| (v + DVec3::new(1e4, -2e4, 5e4)) * scale);
            let a = transform(BASE);
            let mut b = transform(cut);
            for _ in 0..3 {
                assert_eq!(first_intersection(&pair(a, b)), Some([0, 1]));
                b.rotate_left(1);
                assert_eq!(first_intersection(&pair(b, a)), Some([0, 1]));
            }
            let separate = transform(BASE.map(|v| v + z * 1e-7));
            assert_eq!(first_intersection(&pair(a, separate)), None);
        }
    }

    #[test]
    fn proposed_edit_checks_both_changed_and_stationary_faces_without_mutation() {
        let p = DVec3::new(0.25, 0.25, 1.);
        let mut mesh = pair(BASE, [p, p + DVec3::X, p + DVec3::Y]);
        let target = p - 2. * DVec3::Z;
        let edit = (3, p, target);
        assert_eq!(first_new_intersection(&mesh, &[edit]), Some([0, 1]));
        assert_eq!(
            first_new_intersection(&mesh, &[edit, (1, DVec3::X, 2. * DVec3::X)]),
            Some([0, 1])
        );
        assert_eq!(first_intersection(&mesh), None);
        mesh.triangles.reverse();
        assert_eq!(first_new_intersection(&mesh, &[edit]), Some([0, 1]));
        assert_eq!(mesh.positions[3], p);
    }

    #[test]
    fn unrelated_defect_is_reported_globally_but_does_not_block_local_repair() {
        let mut mesh = pair(BASE, BASE);
        mesh.positions.extend(BASE.map(|p| p + DVec3::Z * 10.));
        mesh.triangles.push([6, 7, 8]);
        assert_eq!(first_intersection(&mesh), Some([0, 1]));
        assert_eq!(first_new_intersection(&mesh, &[]), None);
        let p = mesh.positions[6];
        assert_eq!(first_new_intersection(&mesh, &[(6, p, p * 0.9)]), None);
        assert_eq!(
            first_new_intersection(&mesh, &[(6, p, -p + DVec3::X * 0.1)]),
            Some([0, 2])
        );
    }

    #[test]
    fn imported_crown_and_small_edit_have_no_spurious_crossings() {
        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/crown-16.stl"
        ))
        .unwrap();
        let mesh = dentcraft_io::read_stl(&bytes).unwrap();
        assert_eq!(first_intersection(&mesh), None);
        let (i, &p) = mesh
            .positions
            .iter()
            .enumerate()
            .max_by(|(_, a), (_, b)| a.z.total_cmp(&b.z))
            .unwrap();
        assert_eq!(
            first_new_intersection(&mesh, &[(i as u32, p, p + DVec3::Z * 0.001)]),
            None
        );
    }
}
