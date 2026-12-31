//! Deterministic two-triangle edge flips for a compressed outer template.
//! Positions and indices of the vertices are unchanged, including landmark IDs.
//! The entire modified template still has to pass a fresh seated build.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

fn metrics([p, q, r]: [DVec3; 3]) -> (DVec3, f64) {
    let normal = (q - p).cross(r - p);
    let sum = p.distance_squared(q) + q.distance_squared(r) + r.distance_squared(p);
    let quality = 2. * 3.0_f64.sqrt() * normal.length() / sum.max(1e-20);
    (normal.normalize_or_zero(), quality)
}

pub(in crate::api) fn improve(mesh: &mut TriMesh, cervical: &[u32], scale: DVec3) -> bool {
    let mut edges = BTreeMap::new();
    let mut degree = vec![0usize; mesh.positions.len()];
    let mut frozen = vec![false; mesh.positions.len()];
    for &v in cervical {
        frozen[v as usize] = true;
    }
    for (i, t) in mesh.triangles.iter().enumerate() {
        for k in 0..3 {
            let [a, b, c] = [t[k], t[(k + 1) % 3], t[(k + 2) % 3]];
            degree[a as usize] += 1;
            let pair = edges.entry((a.min(b), a.max(b))).or_insert([None; 2]);
            let half = &mut pair[usize::from(a > b)];
            if half.replace((i, c)).is_some() {
                return false;
            }
        }
    }
    let mut changed = vec![false; mesh.triangles.len()];
    let mut inserted = BTreeSet::new();
    for (&(a, b), &[left, right]) in &edges {
        let (Some((i, c)), Some((j, d))) = (left, right) else {
            continue;
        };
        let new_edge = (c.min(d), c.max(d));
        // Keep the occlusal pole fan intact for sample_cap. Never cross
        // cervical constraints or introduce a duplicate / nonmanifold edge.
        if changed[i]
            || changed[j]
            || c == d
            || edges.contains_key(&new_edge)
            || inserted.contains(&new_edge)
            || [a, b, c, d]
                .iter()
                .any(|&v| frozen[v as usize] || degree[v as usize] >= 48)
        {
            continue;
        }
        let [p, q, r, s] = [a, b, c, d].map(|v| mesh.positions[v as usize] * scale);
        let (n0, x) = metrics([p, q, r]);
        let (n1, y) = metrics([q, p, s]);
        let worst = x.min(y);
        // Only slivers on smooth patches. The alternative diagonal must
        // change the local surface by no more than 0.01 mm, preserve the
        // orientation on both halves and improve the worse face substantially.
        if worst > 0.4
            || n0.dot(n1) < 0.995
            || (s - p).dot(n0).abs() > 0.01
            || (r - p).dot(n1).abs() > 0.01
        {
            continue;
        }
        let (n2, u) = metrics([r, s, q]);
        let (n3, v) = metrics([s, r, p]);
        if u.min(v) <= worst * 1.15 || [n2, n3].iter().any(|&n| n.dot(n0).min(n.dot(n1)) < 0.99) {
            continue;
        }
        mesh.triangles[i] = [c, d, b];
        mesh.triangles[j] = [d, c, a];
        inserted.insert(new_edge);
        changed[i] = true;
        changed[j] = true;
    }
    !inserted.is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn diamond() -> TriMesh {
        TriMesh::new(
            vec![
                DVec3::ZERO,
                DVec3::X,
                DVec3::new(0.25, 0.08, 0.),
                DVec3::new(0.25, -0.08, 0.),
            ],
            vec![[0, 1, 2], [1, 0, 3]],
        )
    }

    #[test]
    fn flips_only_safe_slivers_without_reindexing_landmarks() {
        let mut mesh = diamond();
        let positions = mesh.positions.clone();
        assert!(improve(&mut mesh, &[], DVec3::ONE));
        assert_eq!(mesh.positions, positions);
        assert_eq!(mesh.triangles, [[2, 3, 1], [3, 2, 0]]);
        for i in 0..2 {
            let (n, q) = metrics(mesh.triangle(i));
            assert!(n.z > 0.99 && q > 0.32);
        }
        let mut locked = diamond();
        assert!(!improve(&mut locked, &[2], DVec3::ONE));
        locked.positions[2].z = 0.03;
        assert!(!improve(&mut locked, &[], DVec3::ONE));
        let mut nonmanifold = diamond();
        nonmanifold.triangles.push([1, 0, 2]);
        assert!(!improve(&mut nonmanifold, &[], DVec3::ONE));
    }

    #[test]
    fn replay_preserves_legacy_and_remeshed_connectivity() {
        let fdi = Fdi::new(47).unwrap();
        let original = diamond();
        let mut data = vec![47., 0., 0., 0., 0., 0., 0., 1., 1., 0., 0., 1., 1., 1.];
        for p in &original.positions {
            data.extend(p.to_array());
        }
        let (_, legacy) = replay_template(&data, fdi, &[], &original, &[]).unwrap();
        assert_eq!(legacy.triangles, original.triangles);
        data.push(REMESH_V1);
        let (_, new) = replay_template(&data, fdi, &[], &original, &[]).unwrap();
        assert_eq!(new.positions, original.positions);
        assert_eq!(new.triangles, [[2, 3, 1], [3, 2, 0]]);
        assert!(replay_template(&data, fdi, &[], &original, &[0]).is_none());
        data.push(0.);
        assert!(replay_template(&data, fdi, &[], &original, &[]).is_none());
    }
}
