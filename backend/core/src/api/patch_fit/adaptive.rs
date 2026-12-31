//! Project the requested radial contraction onto an estimate of the material
//! that has to remain. This is a proposal, never a substitute for build_crown:
//! DentCraft subsequently sews, thickens and checks the actual seated geometry.
use super::*;

// With two measured contacts the linearized change in clearance is
// [-translation - half_width, +translation - half_width]. Leave inadequate
// or unbalanced evidence to review. The fit loop independently rebuilds and
// evaluates the result, including all wall and opposing constraints.
pub(super) fn balance_pose(
    pose: CrownPlacement,
    fdi: Fdi,
    gaps: [Option<f64>; 2],
    target: f64,
    width: f64,
    fraction: f64,
) -> Option<CrownPlacement> {
    let [Some(m), Some(d)] = gaps else {
        return None;
    };
    if !width.is_finite()
        || width <= 0.
        || !m.is_finite()
        || !d.is_finite()
        || (m - target) * (d - target) >= 0.
        || (m - d).abs() < 0.01
        || m.min(d) <= -1.5
        || m.max(d) >= 1.5
    {
        return None;
    }
    let axis = pose.occlusal.try_normalize()?;
    let x = (pose.mesial - axis * pose.mesial.dot(axis)).try_normalize()?;
    let mesial = if matches!(fdi.quadrant(), 2 | 4) {
        -x
    } else {
        x
    };
    let mut trial = pose;
    trial.origin += mesial * ((m - d) * 0.5).clamp(-0.25, 0.25) * fraction;
    trial.scale.x *= 1. + ((m + d - 2. * target) / width).clamp(-0.05, 0.05) * fraction;
    Some(trial)
}

// Only refine a small, measured tight contact. Locate it on the *seated*
// crown, then distribute a correction on the automatic template in world mm.
// A plateau over the contact avoids sharpening the nearest sample. A C1 skirt
// vanishes outside the support; the assembled trial is checked again.
pub(super) fn relieve_contacts(
    rx: &Prescription,
    built: &TriMesh,
    offset: usize,
    best: Score,
    template: &TriMesh,
    cervical: &[u32],
    pose: CrownPlacement,
) -> Option<TriMesh> {
    let target = rx.contacts.proximal_contact;
    let center = cervical
        .iter()
        .map(|&i| template.positions[i as usize])
        .sum::<DVec3>()
        / cervical.len() as f64;
    let z = pose.occlusal.normalize();
    let y = z.cross(pose.mesial).normalize();
    let x = y.cross(z);
    let mut next = template.clone();
    let mut changed = false;
    let mut locked = vec![false; template.vertex_count()];
    for &i in cervical {
        locked[i as usize] = true;
    }
    for (slot, gap) in best.sides.iter().enumerate() {
        let Some(gap) = *gap else { continue };
        let excess = target - gap;
        if !(0.0005..=0.12).contains(&excess) {
            continue;
        }
        let values = rx.local_samples(built, offset, slot);
        let points: Vec<_> = values
            .iter()
            .skip(1)
            .zip(&built.positions[offset..])
            .filter_map(|(&v, &p)| ((v as f64) <= gap + 0.035).then_some(p))
            .collect();
        if points.is_empty() {
            continue;
        }
        let Some(flank) = rx.flanks[slot].as_ref() else {
            continue;
        };
        let Some(normal) = points
            .iter()
            .filter_map(|&p| flank.normal_at_contact(p))
            .max_by(|a, b| a.dot(x).abs().total_cmp(&b.dot(x).abs()))
        else {
            continue;
        };
        let cosine = normal.dot(x);
        if cosine.abs() < 0.5 {
            continue;
        }
        let step = (excess / cosine).clamp(-0.12, 0.12);
        for (i, (&p, q)) in template
            .positions
            .iter()
            .zip(&mut next.positions)
            .enumerate()
        {
            if locked[i] {
                continue;
            }
            let local = (p - center) * pose.scale;
            if local.x * step >= 0. {
                continue;
            }
            let w = pose.origin + local.x * x + local.y * y + local.z * z;
            let d2 = points
                .iter()
                .map(|&s| s.distance_squared(w))
                .fold(f64::INFINITY, f64::min);
            let weight = contact_weight(d2.sqrt());
            if weight > 0. {
                q.x += step * weight / pose.scale.x;
                changed = true;
            }
        }
    }
    changed.then_some(next)
}

fn contact_weight(distance: f64) -> f64 {
    let t = ((distance - 0.55) / 1.05).clamp(0., 1.);
    1. - t * t * (3. - 2. * t)
}

/// Backtrack on the actual segment between two placements in template space.
/// The endpoints use the same indexed topology and the same fixed cervix.
pub(super) fn halve_step(trial: &mut TriMesh, accepted: &TriMesh) {
    debug_assert_eq!(trial.positions.len(), accepted.positions.len());
    for (p, &start) in trial.positions.iter_mut().zip(&accepted.positions) {
        if *p != start {
            *p = start.lerp(*p, 0.5);
        }
    }
}

pub(super) struct Envelope {
    center: DVec3,
    floor: Vec<f64>,
    adj: Vec<Vec<u32>>,
}

impl Envelope {
    pub(super) fn new(
        template: &TriMesh,
        cervical: &[u32],
        pose: CrownPlacement,
        inner: &InnerSurface,
        params: &BuildParams,
    ) -> Self {
        let bvh = Bvh::build(&inner.mesh);
        let z = pose.occlusal.normalize();
        let y = z.cross(pose.mesial).normalize();
        let x = y.cross(z);
        let center = cervical
            .iter()
            .map(|&i| template.positions[i as usize])
            .sum::<DVec3>()
            / cervical.len() as f64;
        let margin: Vec<_> = inner
            .boundary
            .iter()
            .map(|&v| inner.mesh.positions[v as usize])
            .collect();
        let mut floor: Vec<_> = template
            .positions
            .iter()
            .map(|&p| {
                let q = (p - center) * pose.scale;
                let ray = x * q.x + y * q.y + z * q.z;
                let length = ray.length();
                if length < 0.01 {
                    return 1.;
                }
                let dir = ray / length;
                let mut radius = length;
                // Trace inward, using the distance to the actual lining triangles.
                // Stop at the *first* wall, including on oblique prep surfaces.
                for _ in 0..16 {
                    let Some(h) = bvh.closest_point(&inner.mesh, pose.origin + dir * radius) else {
                        return 1.;
                    };
                    let wall = params.required_thickness(h.point, dir, inner.axis, &margin);
                    let step = h.distance - wall;
                    if step <= 0.001 {
                        break;
                    }
                    radius -= step;
                    if radius < length * 0.31 {
                        break;
                    }
                }
                (radius / length).clamp(0.31, 1.)
            })
            .collect();
        for &i in cervical {
            floor[i as usize] = 1.;
        }
        Self {
            center,
            floor,
            adj: build_vertex_adjacency(template),
        }
    }

    pub(super) fn project(&self, rest: &TriMesh, proposed: &mut TriMesh) {
        let mut gains: Vec<_> = rest
            .positions
            .iter()
            .zip(&proposed.positions)
            .enumerate()
            .map(|(i, (&p, &q))| {
                let d = p.distance(self.center);
                if d < 1e-8 {
                    1.
                } else {
                    (q.distance(self.center) / d).clamp(self.floor[i], 1.)
                }
            })
            .collect();
        // Smooth the compression field, never the anatomical positions. The
        // one-sided diffusion spreads support around sharp wall constraints
        // without violating them or pulling a fixed cervical vertex inwards.
        let mut old = gains.clone();
        for _ in 0..8 {
            old.copy_from_slice(&gains);
            for (i, ns) in self.adj.iter().enumerate() {
                if ns.is_empty() {
                    continue;
                }
                let mean = ns.iter().map(|&v| old[v as usize]).sum::<f64>() / ns.len() as f64;
                gains[i] = old[i].max(mean);
            }
        }
        for ((p, &r), g) in proposed
            .positions
            .iter_mut()
            .zip(&rest.positions)
            .zip(gains)
        {
            *p = if g >= 1. { r } else { self.center.lerp(r, g) };
        }
    }
}

// Keep the two opposing constraints in millimetres. The measured response
// changes when a different cusp becomes limiting or a wall starts binding.
pub(super) struct Control {
    pub(super) value: f64,
    slope: f64,
    target: f64,
}
impl Control {
    pub(super) fn new(target: f64) -> Self {
        Self {
            target,
            value: target,
            slope: 1.,
        }
    }
    pub(super) fn step(&self, gap: Option<f64>) -> f64 {
        let Some(gap) = gap else {
            return 0.;
        };
        ((self.target - gap) / self.slope).clamp(-0.4, 0.4)
    }
    pub(super) fn accepted(&mut self, step: f64, old: Option<f64>, new: Option<f64>) {
        self.value += step;
        if step.abs() > 1e-8
            && let Some((a, b)) = old.zip(new)
        {
            self.slope = ((b - a) / step).clamp(0.35, 2.);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn independent_contact_balance_uses_arch_orientation_and_rejects_missing_or_saturated_data() {
        let p = CrownPlacement {
            origin: DVec3::ZERO,
            occlusal: DVec3::Z,
            mesial: DVec3::X,
            scale: DVec3::ONE,
        };
        let balance = |tooth, distal| {
            balance_pose(
                p,
                Fdi::new(tooth).unwrap(),
                [Some(0.12), distal],
                -0.08,
                10.,
                1.,
            )
        };
        let a = balance(16, Some(-0.18)).unwrap();
        assert!((a.origin.x - 0.15).abs() < 1e-10);
        assert!((a.scale.x - 1.01).abs() < 1e-10);
        assert_eq!(balance(26, Some(-0.18)).unwrap().origin, -a.origin);
        assert!(balance(47, None).is_none());
        assert!(balance(47, Some(-2.)).is_none());
        assert!(balance(47, Some(0.05)).is_none());
    }

    #[test]
    fn rejected_step_is_halved_toward_last_accepted_state() {
        let rest = TriMesh::new(vec![DVec3::X, DVec3::Y, DVec3::Z], vec![[0, 1, 2]]);
        let mut trial = rest.clone();
        trial.positions[2].z = 5.;
        halve_step(&mut trial, &rest);
        halve_step(&mut trial, &rest);
        assert_eq!(trial.positions[2].z, 2.);
        assert_eq!(trial.positions[..2], rest.positions[..2]);
        assert_eq!(trial.triangles, rest.triangles);
        assert_eq!(rest.positions[2], DVec3::Z);
    }

    #[test]
    fn contact_plateau_and_smooth_compact_support() {
        assert_eq!(contact_weight(0.4), 1.);
        assert_eq!(contact_weight(1.7), 0.);
        for i in 0..170 {
            assert!(contact_weight(i as f64 * 0.01) >= contact_weight((i + 1) as f64 * 0.01));
        }
    }

    #[test]
    fn thickness_floor_uses_seated_distances_and_locks_cervix() {
        let rim = vec![
            DVec3::new(-2., -2., 0.),
            DVec3::new(2., -2., 0.),
            DVec3::new(2., 2., 0.),
            DVec3::new(-2., 2., 0.),
        ];
        let inner = InnerSurface {
            mesh: TriMesh::new(
                rim.iter().map(|&p| p + DVec3::Z).collect(),
                vec![[0, 1, 2], [0, 2, 3]],
            ),
            boundary: vec![0, 1, 2, 3],
            target_gaps: vec![0.; 4],
            axis: DVec3::Z,
        };
        let mut p = rim;
        p.push(DVec3::Z * 1.5);
        let template = TriMesh::new(p, vec![[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]]);
        let pose = CrownPlacement {
            origin: DVec3::ZERO,
            occlusal: DVec3::Z,
            mesial: DVec3::X,
            scale: DVec3::new(1., 1., 2.),
        };
        let bounds = Envelope::new(
            &template,
            &inner.boundary,
            pose,
            &inner,
            &BuildParams::new(0.5, 0.5),
        );
        // Ray length 3 mm, lining height 1 mm + 0.5 mm material.
        assert!((bounds.floor[4] - 0.5).abs() < 1e-10);
        let mut candidate = template.clone();
        candidate.positions.fill(DVec3::ZERO);
        bounds.project(&template, &mut candidate);
        assert_eq!(&candidate.positions[..4], &template.positions[..4]);
        assert!(candidate.positions[4].z * pose.scale.z >= 1.5);
    }

    #[test]
    fn secant_is_bounded_and_does_not_invent_missing_contacts() {
        let mut side = Control::new(-0.08);
        assert_eq!(side.step(None), 0.);
        assert_eq!(side.step(Some(-4.)), 0.4);
        let initial = side.step(Some(-0.18));
        side.accepted(initial, Some(-0.18), Some(-0.13));
        assert!((side.step(Some(-0.13)) - 0.1).abs() < 1e-10);
        side.accepted(0.1, Some(-0.13), Some(-0.13));
        assert!(side.step(Some(-0.13)).is_finite());
    }
}
