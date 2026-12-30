//! The radial crown template can end in a fan of long, narrow facets.
//! Insert samples on its spokes before editing, after placement and fitting.
//! Never resample the lining, change a landmark ID, or move an existing point.
use super::{CrownEditor, ImportedMesh, JsValue, TriMesh, make_crown_editor, wasm_bindgen};
use std::{collections::BTreeMap, sync::Arc};

const STEPS: usize = 8;

pub(super) fn sample_cap(mesh: &mut TriMesh, offset: usize) -> bool {
    let mut counts = vec![0u32; mesh.vertex_count()];
    for &v in mesh.triangles.iter().flatten() {
        counts[v as usize] += 1;
    }
    // A single connected, outward-facing radial fan, not a general remesher.
    // Keep the insertion pattern deterministic between rebuilds and on reload.
    let mut poles = counts
        .iter()
        .enumerate()
        .skip(offset)
        .filter(|&(_, &count)| (48..=512).contains(&count));
    let Some((pole, &count)) = poles.next() else {
        return false;
    };
    if poles.next().is_some() {
        return false;
    }
    let center = mesh.positions[pole];
    let mut ring = BTreeMap::new();
    let mut faces = Vec::with_capacity(count as usize);
    let mut axis = None;
    for (i, tri) in mesh.triangles.iter().enumerate() {
        let Some(k) = tri.iter().position(|&id| id as usize == pole) else {
            continue;
        };
        let a = tri[(k + 1) % 3];
        let b = tri[(k + 2) % 3];
        let p = mesh.positions[a as usize];
        let q = mesh.positions[b as usize];
        let n = mesh.triangle_cross(i).normalize_or_zero();
        if (a.min(b) as usize) < offset
            || !(0.30..=1.60).contains(&p.distance(center))
            || p.distance(q) > 0.22
            || n.dot(*axis.get_or_insert(n)) < 0.5
            || ring.insert(a, b).is_some()
        {
            return false;
        }
        faces.push((i, a, b));
    }
    let start = faces[0].1;
    let mut id = start;
    for step in 1..=faces.len() {
        let Some(&next) = ring.get(&id) else {
            return false;
        };
        if (next == start) != (step == faces.len()) {
            return false;
        }
        id = next;
    }

    let mut spokes = BTreeMap::new();
    let mut points = Vec::with_capacity(ring.len() * (STEPS - 1));
    for &end in ring.keys() {
        let mut ids = [pole as u32; STEPS + 1];
        ids[STEPS] = end;
        for (j, v) in ids.iter_mut().enumerate().take(STEPS).skip(1) {
            *v = (mesh.vertex_count() + points.len()) as u32;
            points.push(center.lerp(mesh.positions[end as usize], j as f64 / STEPS as f64));
        }
        spokes.insert(end, ids);
    }
    // Check that the exported float32 corners will still be distinct and
    // consistently oriented, even for a scan far from the coordinate origin.
    let xyz = |v: u32| {
        let i = v as usize;
        let p = if i < mesh.vertex_count() {
            mesh.positions[i]
        } else {
            points[i - mesh.vertex_count()]
        };
        p.as_vec3().as_dvec3()
    };
    let mut pieces = Vec::with_capacity(faces.len() * (2 * STEPS - 1));
    for &(i, a, b) in &faces {
        let u = spokes[&a];
        let v = spokes[&b];
        let n = mesh.triangle_cross(i);
        let from = pieces.len();
        pieces.push([pole as u32, u[1], v[1]]);
        for j in 1..STEPS {
            pieces.push([u[j], u[j + 1], v[j + 1]]);
            pieces.push([u[j], v[j + 1], v[j]]);
        }
        if pieces[from..].iter().any(|t| {
            let [x, y, z] = t.map(xyz);
            (y - x).cross(z - x).dot(n) < 0.5 * n.length_squared() / (STEPS * STEPS) as f64
        }) {
            return false;
        }
    }
    mesh.positions.extend(points);
    for ((i, _, _), patch) in faces.into_iter().zip(pieces.chunks_exact(2 * STEPS - 1)) {
        mesh.triangles[i] = patch[0];
        mesh.triangles.extend_from_slice(&patch[1..]);
    }
    true
}

// Only this entry point starts a new standalone crown. Reconstructions,
// draft restoration and transfers from an existing design keep their IDs.
#[wasm_bindgen]
pub fn make_sculpt_editor(mesh: &ImportedMesh) -> Result<CrownEditor, JsValue> {
    let mut editor = make_crown_editor(mesh)?;
    if editor.closed && sample_cap(&mut editor.mesh, editor.outer_offset) {
        editor.original_mesh = Arc::new(editor.mesh.clone());
    }
    Ok(editor)
}

#[cfg(test)]
mod tests {
    use super::*;
    use glam::DVec3;

    #[test]
    fn cap_subdivision_preserves_surface_ids_volume_and_lining() {
        let n = 64;
        let mut positions = vec![DVec3::NEG_Z];
        let mut triangles = vec![];
        for i in 0..n {
            let theta = std::f64::consts::TAU * i as f64 / n as f64;
            positions.push(DVec3::new(theta.cos(), theta.sin(), 0.));
            let a = i + 1;
            let b = (i + 1) % n + 1;
            triangles.push([0, b, a]);
            triangles.push([n + 1, a, b]);
        }
        positions.push(DVec3::Z * 0.1);
        let original = TriMesh::new(positions, triangles);
        let mut mesh = original.clone();
        assert!(sample_cap(&mut mesh, 1));
        assert!(mesh.is_closed() && mesh.is_consistently_oriented());
        assert_eq!(
            &mesh.positions[..original.vertex_count()],
            original.positions
        );
        for i in (0..original.triangle_count()).step_by(2) {
            assert_eq!(original.triangles[i], mesh.triangles[i]);
        }
        assert!((original.signed_volume() - mesh.signed_volume()).abs() < 1e-12);
        assert!((original.surface_area() - mesh.surface_area()).abs() < 1e-12);
        assert!(!sample_cap(&mut mesh, 1));
        let mut mixed = original.clone();
        assert!(!sample_cap(&mut mixed, 2));
        assert_eq!(mixed.triangles, original.triangles);
    }
}
