//! Crown brushes share one local surface search. The BVH picks a triangle,
//! then a bounded edge walk follows only that sheet of the mesh.
use super::{Bvh, DVec3, SCULPT_LOCK_DISTANCE_MM, TriMesh, point_polyline_distance};
use dentcraft_mesh::VertexAdjacency;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap, HashSet};

// Keep the first position of each vertex across overlapping dabs.
pub(super) fn merge_undo(stroke: &mut Vec<(u32, DVec3)>, dab: Vec<(u32, DVec3)>) {
    let mut recorded: HashSet<_> = stroke.iter().map(|m| m.0).collect();
    stroke.extend(dab.into_iter().filter(|m| recorded.insert(m.0)));
}

pub(super) struct Stamp {
    pub mode: u8,
    pub hit: DVec3,
    pub delta: DVec3,
    pub radius: f64,
    pub strength: f64,
}

// Reuse the distance buffer across dabs. Scratch reset visits only vertices
// discovered last time, even on a large standalone imported crown.
pub(super) struct Walk {
    pub distance: Vec<f64>,
    reached: Vec<usize>,
}

impl Walk {
    pub fn new(count: usize) -> Self {
        Self {
            distance: vec![f64::INFINITY; count],
            reached: Vec::new(),
        }
    }

    pub fn run(
        &mut self,
        mesh: &TriMesh,
        adjacency: &VertexAdjacency,
        seeds: impl IntoIterator<Item = (usize, f64)>,
        radius: f64,
        free: impl Fn(usize) -> bool,
    ) {
        for v in self.reached.drain(..) {
            self.distance[v] = f64::INFINITY;
        }
        let mut queue = BinaryHeap::new();
        let relax = |walk: &mut Walk, i: usize, d: f64, queue: &mut BinaryHeap<_>| {
            if d < radius && d < walk.distance[i] && free(i) {
                if walk.distance[i].is_infinite() {
                    walk.reached.push(i);
                }
                walk.distance[i] = d;
                // All edge lengths are non-negative, so the bit order is numeric.
                queue.push(Reverse((d.to_bits(), i)));
            }
        };
        for (i, d) in seeds {
            relax(self, i, d, &mut queue);
        }
        while let Some(Reverse((bits, i))) = queue.pop() {
            let d = f64::from_bits(bits);
            if d > self.distance[i] {
                continue;
            }
            for &v in adjacency.neighbors(i as u32) {
                let j = v as usize;
                relax(
                    self,
                    j,
                    d + mesh.positions[i].distance(mesh.positions[j]),
                    &mut queue,
                );
            }
        }
    }
}

fn smooth(t: f64) -> f64 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

fn falloff(t: f64) -> f64 {
    // Sigma = radius / 2. Fade the tail to zero with a flat tangent at the rim.
    (-2. * t * t).exp() * (1. - smooth((t - 0.75) * 4.))
}

pub(super) struct Surface {
    bvh: Bvh,
    adjacency: VertexAdjacency,
    walk: Walk,
    mask: Vec<f64>,
    // Closest anatomical anchor and its protection in the reference mesh.
    landmarks: Vec<Option<(usize, f64)>>,
}

impl Surface {
    pub fn new(mesh: &TriMesh, offset: usize, margin: &[DVec3], anchors: &[usize]) -> Self {
        let adjacency = mesh.vertex_adjacency();
        let mut mask = vec![0.; mesh.vertex_count()];
        for (i, weight) in mask.iter_mut().enumerate().skip(offset) {
            // Mixed faces are cervical seams and cut rims. Never cross them.
            if adjacency
                .neighbors(i as u32)
                .iter()
                .any(|&v| (v as usize) < offset)
            {
                continue;
            }
            *weight = if margin.is_empty() {
                1.
            } else {
                let distance = point_polyline_distance(mesh.positions[i], margin);
                smooth((distance - SCULPT_LOCK_DISTANCE_MM) / 0.5)
            };
        }
        let mut landmarks = vec![None; mesh.vertex_count()];
        let mut walk = Walk::new(mesh.vertex_count());
        for &seed in anchors {
            walk.run(mesh, &adjacency, [(seed, 0.)], 0.65, |i| mask[i] > 0.);
            for &i in &walk.reached {
                let protection = 1. - smooth(walk.distance[i] / 0.65);
                if landmarks[i].is_none_or(|(_, previous)| previous < protection) {
                    landmarks[i] = Some((seed, protection));
                }
            }
        }
        Self {
            bvh: Bvh::build(mesh),
            adjacency,
            walk,
            mask,
            landmarks,
        }
    }

    pub fn refit(&mut self, mesh: &TriMesh, moved: impl IntoIterator<Item = u32>) {
        self.bvh.refit(
            mesh,
            moved
                .into_iter()
                .flat_map(|v| self.adjacency.faces(v).iter().copied()),
        );
    }

    pub fn normal(&self, mesh: &TriMesh, vertex: u32) -> DVec3 {
        self.adjacency
            .faces(vertex)
            .iter()
            .map(|&f| mesh.triangle_cross(f as usize))
            .sum::<DVec3>()
            .normalize_or_zero()
    }

    pub fn proposals(&mut self, mesh: &TriMesh, stamp: Stamp) -> Vec<(u32, DVec3, DVec3)> {
        let Some(hit) = self.bvh.closest_point(mesh, stamp.hit) else {
            return Vec::new();
        };
        if hit.distance >= stamp.radius {
            return Vec::new();
        }
        let triangle = mesh.triangles[hit.triangle as usize];
        let seeds = triangle.map(|v| {
            let i = v as usize;
            (i, mesh.positions[i].distance(hit.point))
        });
        self.walk
            .run(mesh, &self.adjacency, seeds, stamp.radius, |i| {
                self.mask[i] > 0.
            });
        let plane = if stamp.mode == 4 {
            let nearest = seeds
                .into_iter()
                .min_by(|a, b| a.1.total_cmp(&b.1))
                .unwrap()
                .0;
            self.normal(mesh, nearest as u32)
        } else {
            DVec3::ZERO
        };
        let mut active = Vec::new();
        for &i in &self.walk.reached {
            let mut weight =
                stamp.strength * self.mask[i] * falloff(self.walk.distance[i] / stamp.radius);
            if let Some((seed, protection)) = self.landmarks[i] {
                // A stroke centred deliberately on a tip can still edit it.
                // Neighbouring tips, fossae and contact landmarks stay anchored.
                let away = smooth((self.walk.distance[seed] - 0.15) / 0.5);
                weight *= 1. - protection * away;
            }
            if weight > 1e-7 {
                active.push((i as u32, weight));
            }
        }
        let smoothed = (stamp.mode == 3).then(|| self.taubin(mesh, &active));
        active
            .into_iter()
            .enumerate()
            .filter_map(|(j, (v, weight))| {
                let p = mesh.positions[v as usize];
                let motion = match stamp.mode {
                    1 => self.normal(mesh, v) * 0.055,
                    2 => self.normal(mesh, v) * -0.055,
                    3 => smoothed.as_ref().unwrap()[j] - p,
                    4 => plane * (hit.point - p).dot(plane).clamp(-0.08, 0.08),
                    _ => stamp.delta,
                };
                let target = p + motion * weight;
                (target.distance(p) > 1e-7).then_some((v, p, target))
            })
            .collect()
    }

    // Extract the touched one-rings. The locked halo gives every active vertex
    // exactly its original neighbours in both Jacobi passes, including at the
    // brush edge. Blend the *pair's* output to keep lambda and mu balanced.
    fn taubin(&self, mesh: &TriMesh, active: &[(u32, f64)]) -> Vec<DVec3> {
        let mut faces: Vec<_> = active
            .iter()
            .flat_map(|&(i, _)| self.adjacency.faces(i).iter().copied())
            .collect();
        faces.sort_unstable();
        faces.dedup();
        let mut map = HashMap::new();
        let mut patch = TriMesh::default();
        for &(i, _) in active {
            map.insert(i, patch.vertex_count() as u32);
            patch.positions.push(mesh.positions[i as usize]);
        }
        for f in faces {
            let t = mesh.triangles[f as usize].map(|i| {
                *map.entry(i).or_insert_with(|| {
                    let j = patch.vertex_count() as u32;
                    patch.positions.push(mesh.positions[i as usize]);
                    j
                })
            });
            patch.triangles.push(t);
        }
        let mut locked = vec![true; patch.vertex_count()];
        locked[..active.len()].fill(false);
        patch.taubin_smooth(1, 0.5, -0.53, Some(&locked), false);
        patch.positions.truncate(active.len());
        patch.positions
    }
}

#[cfg(test)]
mod tests {
    use super::super::{ImportedMesh, make_crown_editor};
    use super::*;

    fn stamp(hit: DVec3, radius: f64) -> Stamp {
        Stamp {
            mode: 0,
            hit,
            delta: DVec3::Z * 0.02,
            radius,
            strength: 1.,
        }
    }

    #[test]
    fn gaussian_has_flat_cutoff_and_preserves_center_strength() {
        assert_eq!(falloff(0.), 1.);
        assert!((falloff(0.5) - (-0.5f64).exp()).abs() < 1e-14);
        assert!(falloff(1. - 1e-5) < 1e-9);
        assert_eq!(falloff(1.), 0.);
        for i in 1..100 {
            assert!(falloff(i as f64 / 100.) < falloff((i - 1) as f64 / 100.));
        }
    }

    #[test]
    fn geodesic_brush_stays_on_picked_side_of_fold_and_follows_moved_faces() {
        // The two sheets share a bridge at x=2 but are only 0.04 mm apart.
        let mut mesh = TriMesh::new(
            vec![
                DVec3::ZERO,
                DVec3::X * 2.,
                DVec3::Y,
                DVec3::new(2., 1., 0.),
                DVec3::Z * 0.04,
                DVec3::new(2., 0., 0.04),
                DVec3::new(0., 1., 0.04),
                DVec3::new(2., 1., 0.04),
            ],
            vec![
                [0, 1, 2],
                [2, 1, 3],
                [3, 1, 5],
                [5, 7, 3],
                [6, 5, 4],
                [6, 7, 5],
            ],
        );
        let mut surface = Surface::new(&mesh, 0, &[], &[]);
        let hit = DVec3::new(0.05, 0.1, 0.04);
        let moves = surface.proposals(&mesh, stamp(hit, 1.2));
        assert_eq!(moves.len(), 2);
        assert!(moves.iter().all(|&(i, _, _)| i == 4 || i == 6));
        let opposite = surface.proposals(&mesh, stamp(DVec3::ZERO, 1.2));
        assert_eq!(opposite.len(), 2);
        assert!(opposite.iter().all(|&(i, _, _)| i == 0 || i == 2));
        // Refit outside the old root bounds, including both sides of the bridge.
        mesh.positions[4].z = 1.5;
        surface.refit(&mesh, [4]);
        let moved = surface.proposals(&mesh, stamp(mesh.positions[4], 0.3));
        assert_eq!(moved.len(), 1);
        assert_eq!(moved[0].0, 4);
    }

    #[test]
    fn margin_transition_and_anatomy_mask_protect_untargeted_tips() {
        let mesh = TriMesh::new(
            vec![
                DVec3::X * 0.9,
                DVec3::X * 1.25,
                DVec3::X * 1.6,
                DVec3::new(1.6, 1., 0.),
            ],
            vec![[0, 1, 3], [1, 2, 3]],
        );
        let mut surface = Surface::new(&mesh, 0, &[DVec3::ZERO], &[3]);
        assert_eq!(surface.mask[0], 0.);
        assert_eq!(surface.mask[1], 0.5);
        assert_eq!(surface.mask[2], 1.);
        let other = surface.proposals(&mesh, stamp(mesh.positions[2], 2.));
        assert!(other.iter().all(|&(i, _, _)| i != 3 && i != 0));
        assert!(other.iter().any(|&(i, _, _)| i == 1));
        let direct = surface.proposals(&mesh, stamp(mesh.positions[3], 2.));
        assert!(
            direct
                .iter()
                .any(|&(i, p, q)| i == 3 && (q.z - p.z - 0.02).abs() < 1e-10)
        );
        let mut partition = Surface::new(&mesh, 1, &[], &[]);
        assert_eq!(partition.mask, vec![0., 0., 1., 0.]);
        assert!(
            partition
                .proposals(&mesh, stamp(mesh.positions[0], 2.))
                .is_empty()
        );
    }

    #[test]
    fn local_taubin_matches_locked_whole_mesh_and_reduces_laplacian_shrinkage() {
        let mesh = TriMesh::uv_sphere(2., 32, 16);
        let surface = Surface::new(&mesh, 0, &[], &[]);
        let mut locked = vec![true; mesh.vertex_count()];
        let mut active = Vec::new();
        for (i, p) in mesh.positions.iter().enumerate() {
            if p.distance(mesh.positions[0]) < 1.3 {
                locked[i] = false;
                active.push((i as u32, 1.));
            }
        }
        let local = surface.taubin(&mesh, &active);
        let mut reference = mesh.clone();
        reference.taubin_smooth(1, 0.5, -0.53, Some(&locked), false);
        let mut laplacian = mesh.clone();
        laplacian.laplacian_smooth(1, 0.5, Some(&locked), false);
        for (&(i, _), p) in active.iter().zip(local) {
            assert!(p.distance(reference.positions[i as usize]) < 1e-10);
        }
        let drift = |m: &TriMesh| (m.signed_volume() - mesh.signed_volume()).abs();
        assert!(drift(&reference) < drift(&laplacian));
    }

    #[test]
    fn imported_crown_two_dabs_undo_and_transform_invalidate_or_refit_index() {
        let mesh = TriMesh::uv_sphere(2., 32, 16);
        let top = mesh.positions[0];
        let mut editor = make_crown_editor(&ImportedMesh {
            mesh: mesh.clone(),
            partition: None,
        })
        .unwrap();
        editor.begin_stroke();
        for _ in 0..2 {
            editor
                .sculpt(top.x, top.y, top.z, 0., 0., 0.01, 1., 0.8, false)
                .unwrap();
        }
        editor.end_stroke();
        assert!(editor.brush_surface.is_some());
        assert_ne!(editor.mesh, mesh);
        assert_eq!(editor.undo.len(), 1);
        editor.undo().unwrap();
        assert_eq!(editor.mesh, mesh);
        assert!(editor.brush_surface.is_none());
        editor
            .sculpt(top.x, top.y, top.z, 0., 0., 0., 1., 0.8, true)
            .unwrap();
        assert_ne!(editor.mesh, mesh);
        editor
            .transform(0., 0., 0., 6., 0., 0., 0., 0., 0., 1., 1.)
            .unwrap();
        assert!(editor.brush_surface.is_none());
        let translated = editor.mesh.positions[0];
        editor
            .sculpt(
                translated.x,
                translated.y,
                translated.z,
                0.,
                0.,
                0.01,
                1.,
                0.8,
                false,
            )
            .unwrap();
        assert!(editor.mesh.positions[0].distance(translated) > 0.005);
        editor.reset();
        assert_eq!(editor.mesh, mesh);
        assert!(editor.brush_surface.is_none());
    }
}
