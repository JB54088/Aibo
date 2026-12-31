//! Crown brushes share one local surface search. A ray hit (or a BVH
//! closest point for XYZ-only clients) seeds a bounded edge walk.
pub(in crate::api) mod arap;
mod deformation;
mod factor;
mod feature;
mod rbf;
mod relief;
mod mask;
pub(super) use mask::Mask;
mod margin_band;
pub(super) use margin_band::MarginBand;

use super::{Bvh, DVec3, SCULPT_LOCK_DISTANCE_MM, TriMesh};
use dentcraft_mesh::VertexAdjacency;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap, HashSet};

// Keep the first position of each vertex across overlapping dabs.
pub(super) fn merge_undo(stroke: &mut Vec<(u32, DVec3)>, dab: Vec<(u32, DVec3)>) {
    let mut recorded: HashSet<_> = stroke.iter().map(|m| m.0).collect();
    stroke.extend(dab.into_iter().filter(|m| recorded.insert(m.0)));
}

#[derive(Clone, Copy)]
pub(super) struct Profile {
    deform: Option<deformation::Command>,
    hardness: f64,
    smoothstep: bool,
    // Preserve the actual ray hit across asynchronous dabs. The closest
    // sheet to the old XYZ can change once the previous dab is applied.
    pick: Option<(u32, DVec3)>,
}

impl Default for Profile {
    fn default() -> Self {
        Self {
            deform: None,
            hardness: 0.5,
            smoothstep: false,
            pick: None,
        }
    }
}

impl Profile {
    pub fn is_arap(self) -> bool {
        self.deform.is_some()
    }

    pub fn parse(args: &[f64]) -> Result<Self, &'static str> {
        let (args, deform) = if matches!(args.len(), 9 | 13) {
            let (base, extra) = args.split_at(args.len() - 7);
            (base, Some(deformation::Command::read(extra)?))
        } else {
            (args, None)
        };
        if args.is_empty() {
            return Ok(Self::default());
        }
        if !matches!(args.len(), 2 | 6)
            || !args.iter().all(|v| v.is_finite())
            || !(0.0..=1.0).contains(&args[0])
            || !matches!(args[1], 0.0 | 1.0)
        {
            return Err("笔刷硬度或衰减参数无效");
        }
        let pick = if args.len() == 6 {
            let w = DVec3::from_slice(&args[3..]);
            if args[2] != args[2] as u32 as f64
                || w.min_element() < -1e-5
                || (w.element_sum() - 1.).abs() > 1e-5
            {
                return Err("笔刷命中坐标无效");
            }
            let w = w.max(DVec3::ZERO);
            Some((args[2] as u32, w / w.element_sum()))
        } else {
            None
        };
        Ok(Self {
            deform,
            hardness: args[0],
            smoothstep: args[1] == 1.,
            pick,
        })
    }

    fn radial_parameter(self, t: f64) -> f64 {
        // Neutral 50% is the original Gaussian. Compress its shoulder at
        // high hardness; at low hardness narrow the core without a cusp.
        let h = 2. * self.hardness - 1.;
        let core = 0.7 * h.max(0.);
        let u = ((t - core) / (1. - core)).clamp(0., 1.);
        u * (1. - h.min(0.) * (1. - u))
    }

    fn weight(self, t: f64) -> f64 {
        let u = self.radial_parameter(t);
        if self.smoothstep {
            1. - smooth(u)
        } else {
            falloff(u)
        }
    }
}

pub(super) struct Stamp {
    pub profile: Profile,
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
        self.run_on(adjacency, seeds, radius, free, |i| mesh.positions[i]);
    }

    fn run_on(
        &mut self,
        adjacency: &VertexAdjacency,
        seeds: impl IntoIterator<Item = (usize, f64)>,
        radius: f64,
        free: impl Fn(usize) -> bool,
        position: impl Fn(usize) -> DVec3,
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
            let p = position(i);
            for &v in adjacency.neighbors(i as u32) {
                let j = v as usize;
                relax(
                    self,
                    j,
                    d + p.distance(position(j)),
                    &mut queue,
                );
            }
        }
    }
}

fn facing(normals: &[f32], i: usize, axis: DVec3) -> f64 {
    glam::Vec3::from_slice(&normals[3 * i..])
        .as_dvec3()
        .dot(axis)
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
    pub(super) margin_band: MarginBand,
    // All changed positions and the one-ring whose normals changed.
    updated: Vec<u32>,
    // O(1) candidate deduplication for BVH traversals. Reuse these buffers
    // across dabs rather than allocating a table per edited vertex.
    // One-based slot in the current patch. Zero denotes a stationary face.
    touched: Vec<u32>,
    move_index: Vec<u32>,
    deformation: Option<deformation::Stroke>,
    pull: Option<rbf::Pull>,
    relief: relief::Relief,
    bvh: Bvh,
    adjacency: VertexAdjacency,
    walk: Walk,
    // Effective mobility is the product of the original anatomical
    // protection and the complement of the user-painted protection.
    mask: Vec<f64>,
    base_mask: Vec<f64>,
    offset: usize,
    positions: Vec<f32>,
    normals: Vec<f32>,
    // Closest anatomical anchor and its protection in the reference mesh.
    landmarks: Vec<Option<(usize, f64)>>,
}

impl Surface {
    pub fn new(mesh: &TriMesh, offset: usize, margin: &[DVec3], anchors: &[usize]) -> Self {
        let margin_band = MarginBand::new(margin);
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
                let distance = margin_band.distance(mesh.positions[i], SCULPT_LOCK_DISTANCE_MM + 0.5);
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
            margin_band,
            updated: Vec::new(),
            touched: vec![0; mesh.triangle_count()],
            move_index: vec![u32::MAX; mesh.vertex_count()],
            deformation: None,
            pull: None,
            relief: relief::Relief::default(),
            bvh: Bvh::build(mesh),
            adjacency,
            walk,
            base_mask: mask.clone(),
            mask,
            landmarks,
            offset,
            positions: mesh
                .positions
                .iter()
                .flat_map(|p| p.as_vec3().to_array())
                .collect(),
            normals: mesh
                .vertex_normals()
                .iter()
                .flat_map(|n| n.as_vec3().to_array())
                .collect(),
        }
    }

    pub fn buffers(&self) -> (Vec<f32>, Vec<f32>) {
        (self.positions.clone(), self.normals.clone())
    }

    pub(super) fn patch(&self) -> Vec<u32> {
        // Keep indices lossless even on meshes with > 2^24 vertices.
        let mut words = Vec::with_capacity(7 * self.updated.len());
        for &v in &self.updated {
            let k = 3 * v as usize;
            words.push(v);
            words.extend(self.positions[k..k+3].iter().map(|x| x.to_bits()));
            words.extend(self.normals[k..k+3].iter().map(|x| x.to_bits()));
        }
        words
    }

    fn incident(&self, moved: impl IntoIterator<Item = u32>) -> Vec<u32> {
        let mut faces: Vec<_> = moved
            .into_iter()
            .flat_map(|v| self.adjacency.faces(v).iter().copied())
            .collect();
        faces.sort_unstable();
        faces.dedup();
        faces
    }

    fn update_buffers(&mut self, mesh: &TriMesh, faces: &[u32]) {
        let mut ring: Vec<_> = faces
            .iter()
            .flat_map(|&f| mesh.triangles[f as usize])
            .collect();
        ring.sort_unstable();
        ring.dedup();
        for &v in &ring {
            let k = 3 * v as usize;
            let n = self.normal(mesh, v);
            let n = if n == DVec3::ZERO { DVec3::Z } else { n };
            self.positions[k..k + 3]
                .copy_from_slice(&mesh.positions[v as usize].as_vec3().to_array());
            self.normals[k..k + 3].copy_from_slice(&n.as_vec3().to_array());
        }
        self.updated = ring;
    }

    pub fn refit(&mut self, mesh: &TriMesh, moved: impl IntoIterator<Item = u32>) {
        let faces = self.incident(moved);
        self.bvh.refit(mesh, faces.iter().copied());
        self.update_buffers(mesh, &faces);
    }

    // Test the final coordinates, including collisions between two moving
    // faces. Restore geometry AND refitted nodes before reporting a failure.
    pub fn apply_checked(
        &mut self,
        mesh: &mut TriMesh,
        moves: &[(u32, DVec3, DVec3)],
    ) -> Result<(), String> {
        use crate::intersections::{bounds, collision, overlaps};
        let faces = self.incident(moves.iter().map(|m| m.0));
        let old: Vec<_> = faces
            .iter()
            .map(|&f| mesh.triangle_cross(f as usize))
            .collect();
        for &(i, _, q) in moves {
            mesh.positions[i as usize] = q;
        }
        if faces.iter().zip(old).any(|(&f, n)| {
            let next = mesh.triangle_cross(f as usize);
            !next.is_finite() || next.length_squared() < 1e-24 || next.dot(n) <= 0.
                || !self.relief.preserves_face(mesh, f as usize, next)
        }) {
            for &(i, p, _) in moves {
                mesh.positions[i as usize] = p;
            }
            return Err("雕刻会导致网格折叠，请减小力度或笔刷半径后重试".into());
        }
        self.bvh.refit(mesh, faces.iter().copied());
        // A moved face can be visited from many overlapping BVH leaves.
        // Reuse its exact post-edit bounds; only load candidate XYZ after
        // overlap, and never keep stale boxes across rollback / undo.
        let regions: Vec<_> = faces.iter().enumerate().map(|(slot, &i)| {
            self.touched[i as usize] = slot as u32 + 1;
            bounds(mesh.triangle(i as usize))
        }).collect();
        let mut crossing = None;
        for (&i, region) in faces.iter().zip(regions.iter().copied()) {
            let a = mesh.triangle(i as usize);
            let mut other = None;
            self.bvh.visit_aabb(&region, |j| {
                let slot = self.touched[j as usize];
                if slot != 0 && (j <= i || !overlaps(region, regions[slot as usize - 1])) {
                    return false;
                }
                let b = mesh.triangle(j as usize);
                if (slot != 0 || overlaps(region, bounds(b))) && collision(a, b) {
                    other = Some(j);
                    return true;
                }
                false
            });
            if let Some(j) = other {
                crossing = Some((i, j));
                break;
            }
        }
        for &i in &faces {
            self.touched[i as usize] = 0;
        }
        if let Some((i, j)) = crossing {
            for &(v, p, _) in moves {
                mesh.positions[v as usize] = p;
            }
            self.bvh.refit(mesh, faces.iter().copied());
            return Err(format!(
                "此操作会导致网格自交（面 {i} 与 {j}），未应用。请减小位移或笔刷力度"
            ));
        }
        self.update_buffers(mesh, &faces);
        if let Some(session) = self.deformation.as_mut() {
            session.accept();
        }
        Ok(())
    }

    pub fn normal(&self, mesh: &TriMesh, vertex: u32) -> DVec3 {
        self.adjacency
            .faces(vertex)
            .iter()
            .map(|&f| mesh.triangle_cross(f as usize))
            .sum::<DVec3>()
            .normalize_or_zero()
    }

    pub(super) fn refine_vertices(&mut self, mesh: &TriMesh, stamp: &Stamp) -> Vec<u32> {
        if self.select(mesh, stamp).is_none() {
            return vec![];
        }
        self.walk.reached.iter().copied()
            .filter(|&i| self.mask[i] == 1. && self.landmarks[i].is_none())
            .map(|i| i as u32).collect()
    }

    fn select(&mut self, mesh: &TriMesh, stamp: &Stamp) -> Option<(DVec3, DVec3)> {
        self.select_region(mesh, stamp, false)
    }

    fn select_region(&mut self, mesh: &TriMesh, stamp: &Stamp, painting: bool) -> Option<(DVec3, DVec3)> {
        let (face, center) = if let Some((face, w)) = stamp.profile.pick {
            if face as usize >= mesh.triangles.len() {
                return None;
            }
            let [a, b, c] = mesh.triangle(face as usize);
            (face, a * w.x + b * w.y + c * w.z)
        } else {
            let hit = self.bvh.closest_point(mesh, stamp.hit)?;
            if hit.distance >= stamp.radius {
                return None;
            }
            (hit.triangle, hit.point)
        };
        let triangle = mesh.triangles[face as usize];
        if triangle.iter().any(|&v| (v as usize) < self.offset) {
            return None;
        }
        let axis = mesh.triangle_cross(face as usize).normalize_or_zero();
        let seeds = triangle.map(|v| (v as usize, mesh.positions[v as usize].distance(center)));
        // Erasing a manually locked region must still be possible. Never
        // let the paint traverse the lining, cervical rim or back face.
        let editable = if painting { &self.base_mask } else { &self.mask };
        self.walk
            .run(mesh, &self.adjacency, seeds, stamp.radius, |i| {
                editable[i] > 0. && facing(&self.normals, i, axis) > 0.
            });
        Some((center, axis))
    }

    fn active_vertices(&self, stamp: &Stamp, axis: DVec3) -> Vec<(u32, f64)> {
        self.weighted_vertices(stamp, |i| facing(&self.normals, i, axis), |t| stamp.profile.weight(t))
    }

    fn weighted_vertices(
        &self,
        stamp: &Stamp,
        angle: impl Fn(usize) -> f64,
        radial: impl Fn(f64) -> f64,
    ) -> Vec<(u32, f64)> {
        let mut active = Vec::new();
        for &i in &self.walk.reached {
            let mut weight = stamp.strength
                * self.mask[i]
                * smooth(angle(i) * 2.)
                * radial(self.walk.distance[i] / stamp.radius);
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
        active
    }

    pub fn proposals(&mut self, mesh: &TriMesh, stamp: Stamp) -> Vec<(u32, DVec3, DVec3)> {
        let Some((center, axis)) = self.select(mesh, &stamp) else {
            return Vec::new();
        };
        let active = self.active_vertices(&stamp, axis);
        let plane = if stamp.mode == 4 {
            fitted_plane(mesh, &active, center, axis)
        } else {
            (center, axis)
        };
        let smoothed = match stamp.mode {
            3 => Some(self.taubin(mesh, &active)),
            5 => Some(self.feature_smooth(mesh, &active)),
            _ => None,
        };
        let mut moves: Vec<_> = active
            .into_iter()
            .enumerate()
            .filter_map(|(j, (v, weight))| {
                let p = mesh.positions[v as usize];
                let motion = match stamp.mode {
                    1 => self.normal(mesh, v) * 0.055,
                    2 => self.normal(mesh, v) * -0.055,
                    3 | 5 => smoothed.as_ref().unwrap()[j] - p,
                    4 => plane.1 * (plane.0 - p).dot(plane.1).clamp(-0.08, 0.08),
                    _ => stamp.delta,
                };
                let target = p + motion * weight;
                (target.distance(p) > 1e-7).then_some((v, p, target))
            })
            .collect();
        if stamp.mode != 0 || (stamp.profile.pick.is_some() && stamp.delta.length() <= 0.201) {
            self.limit_step(mesh, &mut moves);
        }
        moves
    }

    // Extremely narrow facets at a cusp can invert under normal displacement.
    // Backtrack a whole dab uniformly to avoid a ridge along a clipped vertex.
    // This precedes wall constraints. apply_checked still tests the final mesh.
    fn limit_step(&mut self, mesh: &TriMesh, moves: &mut Vec<(u32, DVec3, DVec3)>) {
        let faces = self.incident(moves.iter().map(|m| m.0));
        for (k, m) in moves.iter().enumerate() {
            self.move_index[m.0 as usize] = k as u32;
        }
        let mut scale = 1.;
        for _ in 0..12 {
            if faces.iter().all(|&f| {
                let [a, b, c] = mesh.triangles[f as usize].map(|i| {
                    let p = mesh.positions[i as usize];
                    match moves.get(self.move_index[i as usize] as usize) {
                        Some((_, old, target)) => p + (*target - *old) * scale,
                        None => p,
                    }
                });
                let n = mesh.triangle_cross(f as usize);
                let next = (b - a).cross(c - a);
                next.dot(n) > 0.1 * n.length_squared()
                    && self.relief.preserves_face(mesh, f as usize, next)
            }) {
                break;
            }
            scale *= 0.5;
        }
        for m in moves.iter() {
            self.move_index[m.0 as usize] = u32::MAX;
        }
        if scale < 1. {
            for (_, p, q) in moves.iter_mut() {
                *q = p.lerp(*q, scale);
            }
            moves.retain(|(_, p, q)| p.distance(*q) > 1e-7);
        }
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

// Weighted least-squares fit z = ax + by + c in the hit tangent frame.
// Center first to avoid losing precision far from the scanner origin.
fn fitted_plane(mesh: &TriMesh, active: &[(u32, f64)], center: DVec3, n: DVec3) -> (DVec3, DVec3) {
    let mass: f64 = active.iter().map(|v| v.1).sum();
    if active.len() < 3 || mass <= 1e-12 {
        return (center, n);
    }
    let origin = center
        + active
            .iter()
            .map(|&(i, w)| (mesh.positions[i as usize] - center) * w)
            .sum::<DVec3>()
            / mass;
    let x = n.any_orthonormal_vector();
    let y = n.cross(x);
    let (mut xx, mut xy, mut yy, mut xz, mut yz) = (0., 0., 0., 0., 0.);
    for &(i, w) in active {
        let d = mesh.positions[i as usize] - origin;
        let (u, v, z) = (d.dot(x), d.dot(y), d.dot(n));
        xx += w * u * u;
        xy += w * u * v;
        yy += w * v * v;
        xz += w * u * z;
        yz += w * v * z;
    }
    let det = xx * yy - xy * xy;
    if det <= 1e-10 * (xx + yy).powi(2) {
        return (center, n);
    }
    (
        origin,
        (n - x * ((yy * xz - xy * yz) / det) - y * ((xx * yz - xy * xz) / det)).normalize(),
    )
}

#[cfg(test)]
mod bench;

#[cfg(test)]
mod tests {
    use super::super::{ImportedMesh, make_crown_editor};
    use super::*;

    fn stamp(hit: DVec3, radius: f64) -> Stamp {
        Stamp {
            profile: Profile::default(),
            mode: 0,
            hit,
            delta: DVec3::Z * 0.02,
            radius,
            strength: 1.,
        }
    }

    #[test]
    fn profile_is_monotone_and_input_is_checked() {
        for curve in [0., 1.] {
            for h in [0., 0.25, 0.5, 0.75, 1.] {
                let p = Profile::parse(&[h, curve]).unwrap();
                assert_eq!(p.weight(0.), 1.);
                assert_eq!(p.weight(1.), 0.);
                for n in 1..=100 {
                    let t = n as f64 / 100.;
                    assert!(p.weight(t) <= p.weight(t - 0.01) + 1e-14);
                }
            }
        }
        assert!(Profile::parse(&[f64::NAN, 0.]).is_err());
        assert!(Profile::parse(&[0.5, 0., 0.2, 0., 0., 1.]).is_err());
        assert!(Profile::parse(&[0.5, 0., 1., 0.5, 0.5, 0.5]).is_err());
    }

    #[test]
    fn local_intersection_rollback_restores_bvh_and_normal_cache() {
        let mut mesh = TriMesh::new(
            vec![
                DVec3::ZERO,
                DVec3::X,
                DVec3::Y,
                DVec3::new(-1., -1., 0.1),
                DVec3::new(3., -1., 0.1),
                DVec3::new(-1., 3., 0.1),
            ],
            vec![[0, 1, 2], [3, 4, 5]],
        );
        let mut surface = Surface::new(&mesh, 0, &[], &[]);
        let initial = surface.buffers();
        let original = mesh.clone();
        for q in [DVec3::Z * 0.2, DVec3::X * 2.] {
            assert!(
                surface
                    .apply_checked(&mut mesh, &[(0, DVec3::ZERO, q)])
                    .is_err()
            );
            assert_eq!(mesh, original);
            assert_eq!(surface.buffers(), initial);
            assert_eq!(
                surface
                    .bvh
                    .closest_point(&mesh, DVec3::ZERO)
                    .unwrap()
                    .distance,
                0.
            );
        }
        surface
            .apply_checked(&mut mesh, &[(0, DVec3::ZERO, DVec3::Z * 0.05)])
            .unwrap();
        assert_eq!(
            surface.buffers(),
            Surface::new(&mesh, 0, &[], &[]).buffers()
        );
    }

    #[test]
    fn flatten_uses_a_translated_tilted_plane() {
        let shift = DVec3::new(301., -88., 9.);
        let mesh = TriMesh::new(
            vec![
                shift,
                shift + DVec3::new(1., 0., 0.3),
                shift + DVec3::new(0., 2., -0.4),
                shift + DVec3::new(1., 2., -0.1),
            ],
            vec![[0, 1, 2], [2, 1, 3]],
        );
        let (p, n) = fitted_plane(
            &mesh,
            &[(0, 1.), (1, 0.4), (2, 0.7), (3, 0.5)],
            shift,
            DVec3::Z,
        );
        assert!(mesh.positions.iter().all(|q| (*q - p).dot(n).abs() < 1e-10));
        assert!(n.dot(DVec3::Z) > 0.);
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
        let mut editor = make_crown_editor(&ImportedMesh::new(mesh.clone(), None)).unwrap();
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
