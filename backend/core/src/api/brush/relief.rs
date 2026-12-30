//! Add/remove strokes. Evaluate overlapping dabs in the same material frame.
//! Only the displacement field is filtered. Never smooth the underlying crown.
use super::{DVec3, Profile, Stamp, Surface, TriMesh, smooth};
use std::f64::consts::SQRT_2;

impl Profile {
    // Fade across the disk in squared radius instead of cutting off the
    // outermost quarter sharply. Match the old Gaussian at the centre and
    // half radius: k = 2 + 4 ln(1 - smoothstep(0.25)).
    fn relief_weight(self, t: f64) -> f64 {
        let u = self.radial_parameter(t);
        if self.smoothstep {
            1. - smooth(u)
        } else {
            let r2 = u * u;
            (-1.32040385281841 * r2).exp() * (1. - smooth(r2))
        }
    }
}

#[derive(Default)]
pub(super) struct Relief {
    mode: u8,
    // Zero is unsaved. Only vertices whose positions or normals might change
    // have a snapshot. Reset costs O(touched vertices), including on undo.
    slots: Vec<u32>,
    saved: Vec<(usize, DVec3, DVec3)>,
}

fn normal(normals: &[f32], i: usize) -> DVec3 {
    glam::Vec3::from_slice(&normals[3 * i..]).as_dvec3()
}

impl Relief {
    // A sequence of locally valid dabs can still turn a face through 90°
    // relative to pointer-down. Test again after any wall clipping.
    pub(super) fn preserves_face(&self, mesh: &TriMesh, f: usize, next: DVec3) -> bool {
        if self.mode == 0 {
            return true;
        }
        let [a, b, c] = mesh.triangles[f].map(|i| self.point(mesh, i as usize));
        let original = (b - a).cross(c - a);
        next.dot(original) > 0.1 * original.length_squared()
    }

    pub(super) fn clear(&mut self) {
        self.mode = 0;
        for (i, _, _) in self.saved.drain(..) {
            self.slots[i] = 0;
        }
    }

    fn save(&mut self, mesh: &TriMesh, normals: &[f32], i: usize) {
        if self.slots[i] == 0 {
            self.saved.push((i, mesh.positions[i], normal(normals, i)));
            self.slots[i] = self.saved.len() as u32;
        }
    }

    fn point(&self, mesh: &TriMesh, i: usize) -> DVec3 {
        match self.slots[i] {
            0 => mesh.positions[i],
            k => self.saved[k as usize - 1].1,
        }
    }

    fn normal(&self, normals: &[f32], i: usize) -> DVec3 {
        match self.slots[i] {
            0 => normal(normals, i),
            k => self.saved[k as usize - 1].2,
        }
    }
}

impl Surface {
    fn relief_pick(&self, mesh: &TriMesh, stamp: &Stamp) -> Option<([usize; 3], DVec3)> {
        let (f, w) = if let Some(pick) = stamp.profile.pick {
            pick
        } else {
            let hit = self.bvh.closest_point(mesh, stamp.hit)?;
            if hit.distance >= stamp.radius {
                return None;
            }
            // Convert XYZ-only calls to the same material coordinates as a ray hit.
            let [a, b, c] = mesh.triangle(hit.triangle as usize);
            let n = (b - a).cross(c - a);
            let q = hit.point;
            let w = DVec3::new(
                (b - q).cross(c - q).dot(n),
                (c - q).cross(a - q).dot(n),
                (a - q).cross(b - q).dot(n),
            )
            .max(DVec3::ZERO);
            if w.element_sum() < 1e-24 {
                return None;
            }
            (hit.triangle, w / w.element_sum())
        };
        let tri = mesh.triangles.get(f as usize)?.map(|v| v as usize);
        tri.iter().all(|&i| i >= self.offset).then_some((tri, w))
    }

    pub(super) fn relief_moves(
        &mut self,
        mesh: &TriMesh,
        stamp: &Stamp,
    ) -> Vec<(u32, DVec3, DVec3)> {
        let Some((tri, weights)) = self.relief_pick(mesh, stamp) else {
            return vec![];
        };
        if self.relief.mode != stamp.mode {
            self.relief.clear();
            self.relief.mode = stamp.mode;
            self.relief.slots.resize(mesh.vertex_count(), 0);
        }
        let point = |i| self.relief.point(mesh, i);
        let norm = |i| self.relief.normal(&self.normals, i);
        let blend = |[a, b, c]: [DVec3; 3]| a * weights.x + b * weights.y + c * weights.z;
        let [a, b, c] = tri.map(point);
        let center = blend([a, b, c]);
        let face = (b - a).cross(c - a).normalize_or_zero();
        let hit_normal = blend(tri.map(norm)).normalize_or_zero();
        let axis = if hit_normal.dot(face) > 0.25 {
            hit_normal
        } else {
            face
        };
        let radius = stamp.radius;
        let seeds = tri.map(|i| (i, point(i).distance(center)));
        // A path along two sides of a square costs sqrt(2) times its diagonal.
        // Use a local chord for the radial kernel, with a bounded path along the
        // editable surface. Disconnected sheets and opposite faces never enter.
        self.walk.run_on(
            &self.adjacency,
            seeds,
            radius * SQRT_2,
            |i| {
                self.mask[i] > 0.
                    && norm(i).dot(axis) > 0.
                    && point(i).distance_squared(center) < radius * radius
            },
            point,
        );
        let mut sum = DVec3::ZERO;
        for &i in &self.walk.reached {
            let d = point(i)
                .distance(center)
                .max(self.walk.distance[i] / SQRT_2);
            self.walk.distance[i] = d;
            // One common extrusion direction per dab. Smoothly changing the
            // direction between dabs avoids spreading adjacent vertices apart.
            let n = norm(i);
            let t = d / radius;
            sum += n * ((-6. * t * t).exp() * (1. - smooth(t)) * n.dot(axis));
        }
        let direction = (axis + sum.normalize_or_zero()).normalize_or_zero();
        let active = self.weighted_vertices(
            stamp,
            |i| norm(i).dot(direction),
            |t| stamp.profile.relief_weight(t),
        );
        let sign = if stamp.mode == 1 { 1. } else { -1. };
        // Ease out repeated passes within a stroke. Use actual accepted motion
        // so wall clipping, rejected dabs and undo cannot leave phantom depth.
        let depth = (0.42 * radius).min(0.8);
        let mut steps: Vec<_> = active
            .iter()
            .enumerate()
            .map(|(k, &(v, w))| {
                let i = v as usize;
                self.move_index[i] = k as u32;
                let p = mesh.positions[i];
                let remaining = (1. - p.distance(point(i)) / depth).max(0.);
                0.055 * w * remaining
            })
            .collect();
        // Limit the slope of the *increment* near steep folds, protected
        // landmarks and mask edges. Two synchronous one-ring passes can only
        // reduce a step, never fill a valley or move a fixed vertex.
        let gradient =
            0.055 * stamp.strength * (1.8 + 2. * (stamp.profile.hardness - 0.5).max(0.)) / radius;
        let mut scratch = steps.clone();
        for _ in 0..2 {
            for (k, &(v, _)) in active.iter().enumerate() {
                let p = point(v as usize);
                let mut step = steps[k];
                for &j in self.adjacency.neighbors(v) {
                    let index = self.move_index[j as usize] as usize;
                    let neighbor = steps.get(index).copied().unwrap_or(0.);
                    if neighbor < step {
                        step = step.min(neighbor + gradient * p.distance(point(j as usize)));
                    }
                }
                scratch[k] = step;
            }
            std::mem::swap(&mut scratch, &mut steps);
        }
        let mut moves: Vec<_> = active
            .into_iter()
            .zip(steps)
            .filter_map(|((v, _), step)| {
                let i = v as usize;
                self.move_index[i] = u32::MAX;
                let p = mesh.positions[i];
                (step > 1e-7).then_some((v, p, p + direction * (sign * step)))
            })
            .collect();
        self.limit_step(mesh, &mut moves);
        // The normal cache changes on the full one-ring of a committed move.
        for &(v, _, _) in &moves {
            self.relief.save(mesh, &self.normals, v as usize);
            for &i in self.adjacency.neighbors(v) {
                self.relief.save(mesh, &self.normals, i as usize);
            }
        }
        moves
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_gaussian_has_no_outer_shoulder_or_rim_jump() {
        let p = Profile::default();
        assert_eq!(p.relief_weight(0.), 1.);
        assert!((p.relief_weight(0.5) - (-0.5_f64).exp()).abs() < 1e-12);
        assert_eq!(p.relief_weight(1.), 0.);
        assert!(p.relief_weight(1. - 1e-5) < 1e-9);
        for k in 1..=100 {
            assert!(p.relief_weight(k as f64 / 100.) < p.relief_weight((k - 1) as f64 / 100.));
        }
    }

    #[test]
    fn repeated_relief_preserves_lining_mask_and_back_sheet_and_resets() {
        let mut mesh = TriMesh::new(
            vec![
                DVec3::NEG_Z,
                DVec3::ZERO,
                DVec3::X * 0.3,
                DVec3::Y * 0.3,
                DVec3::new(0.3, 0.3, 0.),
                DVec3::Z * 0.04,
                DVec3::new(0.3, 0., 0.04),
                DVec3::new(0., 0.3, 0.04),
            ],
            vec![[1, 2, 3], [2, 4, 3], [5, 6, 7]],
        );
        let start = mesh.positions.clone();
        let mut surface = Surface::new(&mesh, 1, &[], &[]);
        surface.mask[2] = 0.;
        let stamp = || Stamp {
            mode: 2,
            hit: DVec3::Z * 0.04,
            radius: 0.55,
            strength: 0.6,
            delta: DVec3::ZERO,
            profile: Profile::parse(&[0.5, 0., 0., 1., 0., 0.]).unwrap(),
        };
        let first = surface.propose_edit(&mesh, stamp(), true).unwrap();
        let retry = surface.propose_edit(&mesh, stamp(), true).unwrap();
        assert_eq!(
            retry, first,
            "an uncommitted proposal must not consume depth"
        );
        assert!(first.iter().any(|m| m.0 == 4));
        for _ in 0..20 {
            let moved = surface.propose_edit(&mesh, stamp(), true).unwrap();
            surface.apply_checked(&mut mesh, &moved).unwrap();
        }
        for i in [0, 2, 5, 6, 7] {
            assert_eq!(start[i], mesh.positions[i]);
        }
        let z = mesh.positions[1].z;
        assert!(z < -0.1 && z >= -0.42 * 0.55);
        surface.end_deformation();
        assert!(surface.relief.saved.is_empty());
        let more = surface.propose_edit(&mesh, stamp(), true).unwrap();
        assert!(more.iter().any(|m| m.0 == 1 && m.2.z < z - 0.01));
    }

    #[test]
    fn cumulative_turn_is_checked_again_after_wall_constraints() {
        let mut mesh = TriMesh::new(vec![DVec3::ZERO, DVec3::X, DVec3::Y], vec![[0, 1, 2]]);
        let mut surface = Surface::new(&mesh, 0, &[], &[]);
        surface.relief.mode = 1;
        surface.relief.slots.resize(3, 0);
        surface.relief.save(&mesh, &surface.normals, 2);
        let middle = DVec3::new(0., 0.45, 0.89);
        surface
            .apply_checked(&mut mesh, &[(2, DVec3::Y, middle)])
            .unwrap();
        // Less than 90° since the last step, more than 90° since pointer-down.
        let next = DVec3::new(0., -0.45, 0.89);
        assert!(
            surface
                .apply_checked(&mut mesh, &[(2, middle, next)])
                .is_err()
        );
        assert_eq!(mesh.positions[2], middle);
    }
}
