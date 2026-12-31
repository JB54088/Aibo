//! Bridge only the parts of a retained scan rim that cannot be projected
//! vertically. Each "ear" adds one triangle across two consecutive rim edges.
//! No source triangle or vertex is removed, moved, or reindexed.
use super::{Settings, base, crossings};
use crate::intersections::{bounds, collision, overlaps};
use dentcraft_mesh::{Bvh, TriMesh, VertexAdjacency};
use glam::DVec3;

const MAX_DIAGONAL_MM: f64 = 6.0;
const MAX_BRIDGES: usize = 256;
const MAX_PASSES: usize = 10;

struct ScanIndex {
    tree: Bvh,
    adjacency: VertexAdjacency,
    faces: usize,
}

impl ScanIndex {
    fn intersects(&self, m: &TriMesh, triangle: [DVec3; 3]) -> bool {
        let region = bounds(triangle);
        let hit = |i| {
            let other = m.triangle(i);
            overlaps(region, bounds(other)) && collision(triangle, other)
        };
        let mut found = false;
        self.tree.visit_aabb(&region, |j| {
            found = hit(j as usize);
            found
        });
        // The BVH is immutable. Newly appended ears form a small second set.
        found || (self.faces..m.triangle_count()).any(hit)
    }

    fn bridge(&self, m: &mut TriMesh, rim: &mut Vec<u32>, bad: &mut Vec<bool>, floor: f64) -> bool {
        let n = rim.len();
        if n <= 3 {
            return false;
        }
        let mut candidates = vec![];
        for i in 0..n {
            let left = (i + n - 1) % n;
            if !bad[i] && !bad[left] {
                continue;
            }
            let face = [rim[left], rim[(i + 1) % n], rim[i]];
            // Even a geometrically clear triangle cannot reuse an interior edge.
            if self.adjacency.neighbors(face[0]).contains(&face[1]) {
                continue;
            }
            let [a, b, c] = face.map(|j| m.positions[j as usize]);
            let length = a.distance(b);
            if length > MAX_DIAGONAL_MM || (b - a).cross(c - a).length_squared() <= 1e-24 {
                continue;
            }
            // Prefer short spans and give a 1 mm advantage to a bridge
            // covering two conflicting edges instead of one.
            let cost = length + if bad[left] && bad[i] { 0. } else { 1. };
            candidates.push((cost, i, face));
        }
        candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
        let Some((_, i, face)) = candidates
            .into_iter()
            .find(|(_, _, face)| !self.intersects(m, face.map(|j| m.positions[j as usize])))
        else {
            return false;
        };
        m.triangles.push(face);
        let [a, b, _] = face.map(|j| m.positions[j as usize]);
        let c = a.truncate().extend(floor);
        let d = b.truncate().extend(floor);
        // Local prediction only. Check the entire skirt again before capping.
        bad[(i + n - 1) % n] = self.intersects(m, [b, a, c]) || self.intersects(m, [b, c, d]);
        rim.remove(i);
        bad.remove(i);
        true
    }
}

pub(super) fn attempt(
    m: &mut TriMesh,
    rim: &[u32],
    cfg: &Settings,
) -> Result<&'static str, String> {
    let vertices = m.vertex_count();
    let faces = m.triangle_count();
    let result = project(m, rim.to_vec(), cfg);
    if result.is_err() {
        // A failed build must leave the original cut available for another trial.
        m.positions.truncate(vertices);
        m.triangles.truncate(faces);
    }
    result
}

fn project(m: &mut TriMesh, mut rim: Vec<u32>, cfg: &Settings) -> Result<&'static str, String> {
    if rim.len() < 3 {
        return Err("没有找到可缝合的边界".into());
    }
    let mut index = None;
    let floor = cfg.skirt_floor() as f32 as f64;
    for _ in 0..MAX_PASSES {
        let start = m.triangle_count();
        let bed: Vec<_> = rim
            .iter()
            .map(|&i| m.positions[i as usize].truncate().extend(floor))
            .collect();
        let skirt = base::ring(m, &bed);
        base::stitch(m, &rim, &skirt);
        let pairs = crossings(m, start);
        m.positions.truncate(skirt[0] as usize);
        m.triangles.truncate(start);
        if pairs.is_empty() {
            // Includes the full manifold, orientation, volume and intersection audit.
            return base::finish(m, &rim, cfg);
        }
        let scan = index.get_or_insert_with(|| ScanIndex {
            tree: Bvh::build(m),
            adjacency: m.vertex_adjacency(),
            faces: start,
        });
        // The temporary skirt contributes exactly two triangles per rim edge.
        let mut bad = vec![false; rim.len()];
        for face in pairs.into_iter().flatten().filter(|&i| i >= start) {
            bad[(face - start) / 2] = true;
        }
        while m.triangle_count() - scan.faces < MAX_BRIDGES
            && scan.bridge(m, &mut rim, &mut bad, floor)
        {}
        if m.triangle_count() == start {
            break;
        }
    }
    Err("保留牙面后无法安全搭接侧壁，请调整模型方向或复核口扫边缘".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folded_scan(lip: [[f64; 3]; 3]) -> TriMesh {
        let [a, b, c] = lip;
        TriMesh::new(
            [
                [0., 0., 8.],
                a,
                b,
                c,
                [6., 0., 8.],
                [6., 6., 8.],
                [0., 6., 8.],
                [3., 3., 9.],
            ]
            .into_iter()
            .map(DVec3::from_array)
            .collect(),
            (0..7).map(|i| [i, (i + 1) % 7, 7]).collect(),
        )
    }

    #[test]
    fn resolves_a_curl_without_changing_the_scan_and_survives_stl() {
        let scan = folded_scan([[4., 1., 10.], [2., 0., 7.], [3., 0.5, 7.]]);
        let rim = [0, 1, 2, 3, 4, 5, 6];
        assert!(crossings(&scan, 0).is_empty());
        for flush in [false, true] {
            let cfg = Settings {
                flush,
                ..Settings::default()
            };
            let mut direct = scan.clone();
            let bed: Vec<_> = scan.positions[..7]
                .iter()
                .map(|p| p.truncate().extend(cfg.skirt_floor()))
                .collect();
            let skirt = base::ring(&mut direct, &bed);
            base::stitch(&mut direct, &rim, &skirt);
            assert!(!crossings(&direct, scan.triangle_count()).is_empty());

            let mut result = scan.clone();
            attempt(&mut result, &rim, &cfg).unwrap();
            assert!(result.positions.starts_with(&scan.positions));
            assert!(result.triangles.starts_with(&scan.triangles));
            let restored =
                dentcraft_io::read_stl(&dentcraft_io::write_stl_binary(&result)).unwrap();
            super::super::audit(&restored).unwrap();
        }
    }

    #[test]
    fn unresolved_fold_leaves_no_partial_bridges() {
        let mut m = folded_scan([[4., 0., 10.], [3., -1., 7.], [3., 0.45, 7.]]);
        assert!(crossings(&m, 0).is_empty());
        let original = m.clone();
        assert!(attempt(&mut m, &[0, 1, 2, 3, 4, 5, 6], &Settings::default()).is_err());
        assert_eq!(m.positions, original.positions);
        assert_eq!(m.triangles, original.triangles);
    }
}
