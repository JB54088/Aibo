//! Conservative fitting for a selected patch of a continuous scan.
//! Compare complete certified builds. Never nudge the lining or accept an unchecked mesh.
use super::*;

mod adaptive;
mod flanks;
mod remesh;
pub(super) use flanks::LocalFlank;
pub(super) use remesh::improve as remesh_template;
pub(super) const REMESH_V1: f64 = -1.;

struct Neighbourhood {
    tangent: DVec3,
    center: DVec3,
    high: f64,
    samples: Vec<DVec3>,
    included: Vec<bool>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_retains_middle_contact_but_excludes_preparation_and_gingiva() {
        let rim = vec![
            DVec3::new(-3., -3., 0.),
            DVec3::new(3., -3., 0.),
            DVec3::new(3., 3., 0.),
            DVec3::new(-3., 3., 0.),
            DVec3::new(0., 0., 5.),
        ];
        let inner = InnerSurface {
            mesh: TriMesh::new(rim, vec![[0, 4, 1], [1, 4, 2], [2, 4, 3], [3, 4, 0]]),
            boundary: vec![0, 1, 2, 3],
            target_gaps: vec![0.; 5],
            axis: DVec3::Z,
        };
        let mut points = vec![];
        for i in -12..=12 {
            for side in [-1., 1.] {
                points.push(DVec3::new(side * 5.5, i as f64 / 12., 4.));
            }
        }
        let contact = DVec3::new(3.2, 0., 1.4);
        let gingiva = DVec3::new(3.8, 0., 0.1);
        let prep = DVec3::new(2.7, 0., 0.5);
        points.extend([contact, gingiva, prep]);
        let n = neighbourhood(&TriMesh::new(points, vec![]), &inner).unwrap();
        assert!(n.samples.contains(&contact));
        assert!(!n.samples.contains(&gingiva));
        assert!(!n.samples.contains(&prep));
        assert!(n.tangent.x.abs() > 0.999);
    }
}

fn neighbourhood(patch: &TriMesh, inner: &InnerSurface) -> Option<Neighbourhood> {
    let rim = &inner.boundary;
    let center = rim
        .iter()
        .map(|&i| inner.mesh.positions[i as usize])
        .sum::<DVec3>()
        / rim.len() as f64;
    let z = inner.axis.normalize();
    let top = inner
        .mesh
        .positions
        .iter()
        .map(|p| (*p - center).dot(z))
        .fold(0., f64::max);
    let r = rim
        .iter()
        .map(|&i| inner.mesh.positions[i as usize].distance(center))
        .sum::<f64>()
        / rim.len() as f64;
    // The high shoulder outside the margin gives an arch direction even when the
    // scan has one connected component. Reject ambiguous, nearly isotropic data.
    let mut pts = Vec::new();
    let mut largest = DVec3::ZERO;
    let high = top * 0.68;
    for &p in &patch.positions {
        let q = p - center;
        let v = q - z * q.dot(z);
        if q.dot(z) < high || v.length() < r * 1.14 || v.length() > 2.3 * r {
            continue;
        }
        if v.length_squared() > largest.length_squared() {
            largest = v;
        }
        pts.push((p, v));
    }
    if pts.len() < 32 {
        return None;
    }
    let mut x = largest.try_normalize()?;
    for _ in 0..8 {
        x = pts
            .iter()
            .map(|(_, v)| *v * v.dot(x))
            .sum::<DVec3>()
            .try_normalize()?;
    }
    let energy = pts.iter().map(|(_, v)| v.dot(x).powi(2)).sum::<f64>();
    if energy < 0.72 * pts.iter().map(|(_, v)| v.length_squared()).sum::<f64>() {
        return None;
    }
    // Orient toward the larger observed patch, usually the mesial side of a terminal molar.
    if pts.iter().map(|(_, v)| v.dot(x)).sum::<f64>() < 0. {
        x = -x;
    }
    let extent = |dir: DVec3| {
        rim.iter()
            .map(|&i| (inner.mesh.positions[i as usize] - center).dot(dir))
            .fold(0., f64::max)
    };
    // The high cusps give an arch direction, but on a tilted insertion axis
    // the most restrictive contact often lies several mm below those cusps.
    // Sample both proximal flanks from the actual connected patch. A separate
    // local margin height prevents gingiva being interpreted as a neighbour.
    let (a, b) = (extent(x), extent(-x));
    let y = z.cross(x);
    let collar: Vec<_> = rim
        .iter()
        .map(|&i| {
            let q = inner.mesh.positions[i as usize] - center;
            DVec3::new(q.dot(x), q.dot(y), q.dot(z))
        })
        .collect();
    let half_depth = extent(y).max(extent(-y));
    let lining = Bvh::build(&inner.mesh);
    let included: Vec<_> = patch
        .positions
        .iter()
        .map(|&p| {
            let q = p - center;
            let side = q.dot(x);
            let width = if side > 0. { a } else { b };
            let lateral = q.dot(y);
            if side.abs() < width * 0.72
                || side.abs() > width + 3.5
                || lateral.abs() > half_depth * 0.96
            {
                return false;
            }
            let mut edge = None;
            for (&u, &v) in collar.iter().zip(collar.iter().cycle().skip(1)) {
                if (u.y > lateral) != (v.y > lateral) {
                    let e = u.lerp(v, (lateral - u.y) / (v.y - u.y));
                    if e.x * side > 0. && edge.is_none_or(|old: DVec3| e.x.abs() > old.x.abs()) {
                        edge = Some(e);
                    }
                }
            }
            let Some(edge) = edge else { return false };
            // A proximal undercut may overhang its side of the collar. Use
            // distance from the lining in 3D instead of clipping to the widest
            // rim point (which incorrectly discards precisely that obstruction).
            if q.dot(z) < edge.z + 0.50 || side.abs() < edge.x.abs() - 0.40 {
                return false;
            }
            lining
                .closest_point(&inner.mesh, p)
                .is_some_and(|h| h.distance > 0.16)
        })
        .collect();
    let samples: Vec<_> = patch
        .positions
        .iter()
        .zip(&included)
        .filter_map(|(&p, &keep)| keep.then_some(p))
        .collect();
    (samples.len() >= 24).then_some(Neighbourhood {
        tangent: x,
        center,
        high,
        samples,
        included,
    })
}

#[derive(Clone, Copy)]
struct Score {
    gap: Option<f64>,
    opposing: Option<constraint_fit::Opposition>,
    proximal: Option<f64>,
    sides: [Option<f64>; 2],
    total: f64,
}

impl Score {
    fn limiting_opposition(self) -> Option<f64> {
        self.gap
            .into_iter()
            .chain(self.opposing.and_then(|o| o.signed))
            .min_by(f64::total_cmp)
    }

    fn preserves_opposition(self, prior: Self, target: f64) -> bool {
        prior
            .opposing
            .is_none_or(|old| self.opposing.is_some_and(|next| next.allows(old, target)))
    }

    fn limiting_contact(self) -> Option<f64> {
        self.sides
            .into_iter()
            .chain([self.proximal])
            .flatten()
            .min_by(f64::total_cmp)
    }

    // A smaller pooled error must not hide deeper interference on the
    // other side or claim improvement by moving outside measured support.
    fn preserves_flanks(&self, previous: Self, target: f64) -> bool {
        previous
            .sides
            .into_iter()
            .zip(self.sides)
            .all(|(old, new)| {
                old.is_none_or(|before| {
                    new.is_some_and(|after| {
                        target - after <= (target - before).max(0.0005)
                            && ((before - target).abs() > 0.0005
                                || (after - target).abs() <= 0.0005)
                    })
                })
            })
    }
}

impl Prescription {
    pub(super) fn set_local_frame(&mut self, patch: &TriMesh, inner: &InnerSurface, fdi: Fdi) {
        self.patch_axis = None;
        self.shoulder.clear();
        self.flanks = Default::default();
        if self.local
            && let Some(n) = neighbourhood(patch, inner)
        {
            let mut mesial = n.tangent;
            let mut oriented = false;
            // In a registered arch, determine anterior from the midline of
            // the opposite arch. Counting neighbouring vertices can flip a
            // posterior crown by 180 degrees after a tiny seed displacement.
            if let Some(other) = &self.scans[2]
                && let Some(b) = other.bounds()
            {
                let width = b.max.x - b.min.x;
                let depth = b.max.y - b.min.y;
                let mid = 0.5 * (b.max.x + b.min.x);
                if width > 40. && depth > 32. {
                    let mut votes = [0usize; 2];
                    for p in &other.positions {
                        if (p.x - mid).abs() > width * 0.14 {
                            continue;
                        }
                        if p.y - b.min.y < depth * 0.24 {
                            votes[0] += 1;
                        }
                        if b.max.y - p.y < depth * 0.24 {
                            votes[1] += 1;
                        }
                    }
                    let front = if votes[0] > 2 * votes[1] + 100 {
                        Some(-DVec3::Y)
                    } else if votes[1] > 2 * votes[0] + 100 {
                        Some(DVec3::Y)
                    } else {
                        None
                    };
                    if let Some(mut toward) = front {
                        // Anterior contacts approach the arch midline.
                        // Avoid inferring an incisor's side from the larger
                        // number of scanned vertices on either neighbour.
                        if fdi.code() % 10 < 5 {
                            let dx = mid - n.center.x;
                            toward = if dx.abs() > 1. {
                                DVec3::X * dx.signum()
                            } else {
                                DVec3::ZERO
                            };
                        }
                        oriented = toward.dot(mesial).abs() > 0.55;
                        if oriented && toward.dot(mesial) < 0. {
                            mesial = -mesial;
                        }
                    }
                }
            }
            self.patch_axis = Some(if matches!(fdi.quadrant(), 2 | 4) {
                -mesial
            } else {
                mesial
            });
            self.flanks = flanks::extract(patch, &n, inner.axis, mesial, oriented);
            // The path check retains every possible obstruction, including
            // disconnected or ambiguous surfaces excluded from contact reports.
            self.shoulder = n.samples;
        }
    }

    // Scale each template ray before assembly. A positive factor preserves
    // vertex direction about the seating origin. The cervical ring stays fixed.
    fn clearance_template(
        &self,
        template: &TriMesh,
        cervical: &[u32],
        pose: CrownPlacement,
        contact: f64,
        goal: f64,
    ) -> TriMesh {
        let mut out = template.clone();
        let other = self.scans[2].as_ref().zip(self.scan_bvh(2));
        let z = pose.occlusal.normalize();
        let y = z.cross(pose.mesial).normalize();
        let x = y.cross(z);
        let center = cervical
            .iter()
            .map(|&i| template.positions[i as usize])
            .sum::<DVec3>()
            / cervical.len() as f64;
        let mut factors = vec![1.; template.positions.len()];
        let mut fixed = vec![false; factors.len()];
        // Sort the shoulder in placement coordinates. A lateral range query
        // preserves all obstructions, including ones above the insertion ray.
        let mut shoulders: Vec<_> = self
            .shoulder
            .iter()
            .map(|&p| {
                let q = p - pose.origin;
                DVec3::new(q.dot(x), q.dot(y), q.dot(z))
            })
            .collect();
        shoulders.sort_unstable_by(|a, b| a.y.total_cmp(&b.y));
        let bound = |at: DVec3, block: bool, radius: f64| {
            let lo = shoulders.partition_point(|q| q.y < at.y - radius);
            let hi = shoulders.partition_point(|q| q.y <= at.y + radius);
            shoulders[lo..hi]
                .iter()
                .filter_map(|q| {
                    let side = q.x * at.x.signum();
                    let h = q.z - at.z;
                    let d = (q.y - at.y).powi(2) + (if block { h.min(0.) } else { h }).powi(2);
                    (side > 0. && d < radius * radius).then_some(side + d * 0.08)
                })
                .fold(f64::INFINITY, f64::min)
        };
        for &v in cervical {
            fixed[v as usize] = true;
        }
        for (i, p) in template.positions.iter().enumerate() {
            if fixed[i] {
                continue;
            }
            let delta = (*p - center) * pose.scale;
            let ray = delta.x * x + delta.y * y + delta.z * z;
            let length = ray.length();
            if length < 0.01 {
                continue;
            }
            let dir = ray / length;
            let mut factor: f64 = 1.;
            // Limit the radial envelope by the neighbouring shoulder. Only
            // rays facing the sampled part of the arch have a proximal bound.
            if delta.x.abs() > 1. && !self.shoulder.is_empty() {
                let block = self.process.block;
                let local = bound(delta, block, 2.);
                if local.is_finite() {
                    // The initial radial projection also lowers axial height.
                    // Re-evaluate the bound at that lower point to avoid
                    // placing the surface inside a flared adjacent wall.
                    let mut t = ((local - contact) / delta.x.abs()).clamp(0.31, 1.);
                    if t < 1. && block {
                        for _ in 0..2 {
                            let end = local.min(bound(delta * t, true, 1.5));
                            t = t.min((end - contact) / delta.x.abs());
                        }
                    }
                    factor = factor.min(t);
                }
            }
            let Some((opp, bvh)) = other else {
                factors[i] = factor.clamp(0.31, 1.);
                continue;
            };
            // Intersections are measured from the seat, so the first crossing is
            // used even where a distant cusp is closer than the opposing face.
            let crossing = bvh
                .raycast(opp, pose.origin, dir)
                .map_or(f64::INFINITY, |h| h.t);
            let mut max_len = length.min(crossing - goal.min(0.));
            if goal > 0. {
                // Sphere tracing catches grazing cusps whose triangle is never hit
                // by the centre ray. Stop at the first padded contact, not the far side.
                let mut t = 0.;
                for _ in 0..28 {
                    let Some(cp) = bvh.closest_point(opp, pose.origin + dir * t) else {
                        break;
                    };
                    let room = cp.distance - goal - 0.075;
                    if room < 0.002 {
                        max_len = max_len.min(t);
                        break;
                    }
                    t += room;
                    if t >= max_len {
                        break;
                    }
                }
            }
            factor = factor.min(max_len / length);
            factors[i] = factor.clamp(0.31, 1.);
        }
        let adj = build_vertex_adjacency(template);
        for _ in 0..4 {
            let prev = factors.clone();
            for (i, ns) in adj.iter().enumerate() {
                if fixed[i] || ns.is_empty() {
                    continue;
                }
                let mean = ns.iter().map(|&j| prev[j as usize]).sum::<f64>() / ns.len() as f64;
                factors[i] = prev[i] * 0.4 + mean.min(prev[i] + 0.002) * 0.6;
            }
        }
        for (p, f) in out.positions.iter_mut().zip(factors) {
            if f < 1. {
                *p = center + (*p - center) * f;
            }
        }
        out
    }

    pub(super) fn fit_patch(
        &mut self,
        inner: &InnerSurface,
        params: &BuildParams,
        crown: &mut Crown,
        automatic: Option<(Fdi, &mut TriMesh, &[u32], &mut CrownPlacement)>,
        adjust: bool,
    ) {
        let offset = inner.mesh.positions.len();
        // Jaw motion and static inspection measure the opposing envelope along
        // the scan's vertical axis, even if an oblique insertion axis was chosen.
        let dir = if inner.axis.z < 0. {
            -DVec3::Z
        } else {
            DVec3::Z
        };
        let other = self.scans[2]
            .as_ref()
            .zip(self.scan_bvh(2))
            .map(|(mesh, bvh)| {
                let plane = mesh
                    .positions
                    .iter()
                    .map(|p| p.dot(dir))
                    .fold(f64::INFINITY, f64::min)
                    - 1.;
                (mesh, bvh, plane)
            });
        let clearance = self.contacts.occlusal_clearance;
        let target = self.contacts.proximal_contact;
        let score = |candidate: &Crown| {
            let opposing = other.map(|(opp, bvh, plane)| {
                constraint_fit::opposition(&candidate.mesh, offset, opp, bvh, dir, plane, clearance)
            });
            let gap = opposing.and_then(|o| o.axial);
            let mut proximal: Option<f64> = None;
            if !self.shoulder.is_empty() {
                let bvh = Bvh::build(&candidate.mesh);
                for &p in &self.shoulder {
                    let Some(h) = bvh.closest_point(&candidate.mesh, p) else {
                        continue;
                    };
                    let t = candidate.mesh.triangles[h.triangle as usize];
                    if t.iter().any(|&v| (v as usize) < offset) {
                        continue;
                    }
                    let n = candidate.mesh.triangle_cross(h.triangle as usize);
                    let d = if (p - h.point).dot(n) < 0. {
                        -h.distance
                    } else {
                        h.distance
                    };
                    proximal = Some(proximal.map_or(d, |old| old.min(d)));
                }
            }
            let total = gap.map_or(0., |g| (clearance - g).max(0.))
                + opposing.map_or(0., |o| {
                    o.rms + o.signed.map_or(0., |d| (clearance - d).max(0.))
                })
                + proximal.map_or(0., |d| (d - target).abs());
            Score {
                gap,
                opposing,
                proximal,
                // Refine individual flanks only after a trial has passed
                // the cheaper objective and opposing-surface checks.
                sides: [None; 2],
                total,
            }
        };
        let mut best = score(crown);
        best.sides = self.local_gaps(&crown.mesh, offset);
        if let Some((fdi, template, cervical, pose)) = automatic
            && best.total > 0.005
        {
            let mut fitted = self.clearance_template(template, cervical, *pose, target, clearance);
            let evaluate = |mesh: &TriMesh,
                            at: CrownPlacement,
                            prior: Score,
                            topology_only: bool|
             -> Option<(Crown, Score)> {
                let valid = build_crown(inner, mesh, cervical, at, params).ok()?;
                let mut trial = score(&valid);
                let better = if topology_only {
                    trial.total <= prior.total
                } else {
                    trial.total + 0.00001 < prior.total
                };
                if !better
                    || !trial.preserves_opposition(prior, clearance)
                    || trial.gap.unwrap_or(f64::NEG_INFINITY).min(clearance)
                        < prior.gap.unwrap_or(f64::NEG_INFINITY).min(clearance) - 0.0005
                    || (prior.proximal.is_some() && trial.proximal.is_none())
                {
                    return None;
                }
                trial.sides = self.local_gaps(&valid.mesh, offset);
                (trial.preserves_flanks(prior, target)
                    && crate::intersections::first_intersection(&valid.mesh).is_none())
                .then_some((valid, trial))
            };
            // Most seats accept the full projection. When it would fold a wall,
            // estimate the thickness-limited envelope once and line-search there.
            let mut envelope = None;
            let mut accepted = evaluate(&fitted, *pose, best, false);
            if accepted.is_none() {
                let bounds = adaptive::Envelope::new(template, cervical, *pose, inner, params);
                bounds.project(template, &mut fitted);
                envelope = Some(bounds);
                accepted = evaluate(&fitted, *pose, best, false);
                for _ in 0..3 {
                    if accepted.is_some() {
                        break;
                    }
                    adaptive::halve_step(&mut fitted, template);
                    accepted = evaluate(&fitted, *pose, best, false);
                }
            }
            if let Some((valid, trial)) = accepted {
                *crown = valid;
                best = trial;
                let mut side = adaptive::Control::new(target);
                let mut top = adaptive::Control::new(clearance);
                let mut alpha = 1.;
                let mut reduced = None;
                for _ in 0..4 {
                    if best
                        .limiting_contact()
                        .is_none_or(|v| (v - target).abs() < 0.0005)
                        && best
                            .limiting_opposition()
                            .is_none_or(|v| v >= clearance - 0.0005)
                    {
                        break;
                    }
                    let dx = alpha * side.step(best.limiting_contact());
                    let dz = alpha * top.step(best.limiting_opposition()).max(0.);
                    if dx == 0. && dz == 0. {
                        break;
                    }
                    let mut next = reduced.take().unwrap_or_else(|| {
                        let mut next = self.clearance_template(
                            template,
                            cervical,
                            *pose,
                            side.value + dx,
                            top.value + dz,
                        );
                        if let Some(bounds) = &envelope {
                            bounds.project(template, &mut next);
                        }
                        next
                    });
                    let Some((valid, trial)) = evaluate(&next, *pose, best, false) else {
                        adaptive::halve_step(&mut next, &fitted);
                        reduced = Some(next);
                        alpha *= 0.5;
                        continue;
                    };
                    side.accepted(dx, best.limiting_contact(), trial.limiting_contact());
                    top.accepted(dz, best.limiting_opposition(), trial.limiting_opposition());
                    *crown = valid;
                    best = trial;
                    fitted = next;
                    alpha = 1.;
                }
                for _ in 0..2 {
                    let Some(next) = adaptive::relieve_contacts(
                        self,
                        &crown.mesh,
                        offset,
                        best,
                        &fitted,
                        cervical,
                        *pose,
                    ) else {
                        break;
                    };
                    let Some((valid, trial)) = evaluate(&next, *pose, best, false) else {
                        break;
                    };
                    if best.sides.into_iter().zip(trial.sides).any(|(old, new)| {
                        old.is_some_and(|a| {
                            new.is_none_or(|b| (b - target).abs() > (a - target).abs().max(0.0005))
                        })
                    }) {
                        break;
                    }
                    *crown = valid;
                    best = trial;
                    fitted = next;
                }
                let width = fitted
                    .bounds()
                    .map_or(0., |b| (b.max.x - b.min.x) * pose.scale.x);
                for fraction in [1., 0.5] {
                    let Some(at) =
                        adaptive::balance_pose(*pose, fdi, best.sides, target, width, fraction)
                    else {
                        break;
                    };
                    let Some((valid, trial)) = evaluate(&fitted, at, best, false) else {
                        continue;
                    };
                    if !best.sides.into_iter().zip(trial.sides).all(|(old, new)| {
                        old.zip(new).is_some_and(|(a, b)| {
                            (b - target).abs() <= (a - target).abs().max(0.0005)
                        })
                    }) {
                        continue;
                    }
                    *pose = at;
                    *crown = valid;
                    best = trial;
                    break;
                }
                let mut improved = fitted.clone();
                if remesh_template(&mut improved, cervical, pose.scale)
                    && let Some((valid, trial)) = evaluate(&improved, *pose, best, true)
                {
                    *crown = valid;
                    best = trial;
                    fitted = improved;
                }
                *template = fitted;
            }
        }
        // The final seating-path adjustment must pass the same guards. In
        // particular it must not reintroduce a collision resolved by the fit.
        // A measurement-only refit (e.g. replaying a sculpt) never moves it.
        let mut shadow_warning = None;
        let mut final_gap = self.shadow_gap;
        if adjust && self.shadow.is_some() {
            let mut trial = crown.clone();
            match self.adapt(&mut trial, inner, params, &self.contacts, true) {
                Ok((_, gap)) if trial.mesh.positions == crown.mesh.positions => {
                    final_gap = gap;
                    *crown = trial;
                }
                Ok((_, gap)) => {
                    let measured = Score {
                        sides: self.local_gaps(&trial.mesh, offset),
                        ..score(&trial)
                    };
                    if measured.preserves_opposition(best, clearance)
                        && measured.preserves_flanks(best, target)
                        && crate::intersections::first_intersection(&trial.mesh).is_none()
                    {
                        final_gap = gap;
                        best = measured;
                        *crown = trial;
                    } else {
                        shadow_warning = Some(
                            "就位道调整与接触或网格约束冲突，已保留调整前的牙冠，请复核。"
                                .to_owned(),
                        );
                    }
                }
                Err(e) => shadow_warning = Some(format!("邻牙倒凹约束失败，请复核。{e}")),
            }
            if shadow_warning.is_some() {
                final_gap = self
                    .shadow_measurement(&crown.mesh, offset)
                    .into_iter()
                    .flatten()
                    .min_by(f64::total_cmp);
            }
        }
        // An unsegmented arch has a second, independent measurement: the
        // vertical antagonist envelope. Require both measurements to pass.
        if adjust
            && shadow_warning.is_none()
            && let Some((candidate, _, next_gap, retract)) = self.gap_candidate(
                crown,
                &crown.mesh,
                inner,
                params,
                &self.contacts,
                (best.gap, final_gap),
            )
            && let next = (Score {
                sides: self.local_gaps(&candidate.mesh, offset),
                ..score(&candidate)
            })
            && next.preserves_flanks(best, target)
            && next.preserves_opposition(best, clearance)
            && let (Some(before), Some(after)) = (best.gap, next.gap)
            && after >= clearance
            && (after < before || retract)
            && best.proximal.is_none_or(|old| {
                next.proximal
                    .is_some_and(|p| (p - target).abs() <= (old - target).abs().max(0.0005))
            })
            && crate::intersections::first_intersection(&candidate.mesh).is_none()
        {
            *crown = candidate;
            final_gap = next_gap;
            best = next;
        }
        self.shadow_gap = final_gap;
        let fmt = |v: Option<f64>| v.map_or_else(|| "无读数".to_owned(), |d| format!("{d:.3} mm"));
        let fmt_local = |v: Option<f64>| match v {
            Some(d) if d <= -1.50 => "≤ -1.50 mm（超出局部量程）".to_owned(),
            _ => fmt(v),
        };
        let residual = best
            .limiting_opposition()
            .is_none_or(|d| (d - clearance).abs() >= 0.0005)
            || best
                .opposing
                .is_none_or(|o| o.signed.is_none() || o.axial.is_none() || o.crossings > 0)
            || best.proximal.is_none_or(|d| (d - target).abs() > 0.0005)
            || best
                .sides
                .iter()
                .any(|v| v.is_none_or(|d| (d - target).abs() > 0.0005));
        self.report = format!(
            "局部扫描 · 邻面估计 {}（目标 {target:.3} mm）· 对颌 {}（目标 {clearance:.3} mm）。开放邻面估计近中 {}，远中 {}。{}{}",
            fmt(best.proximal),
            fmt(best.gap),
            fmt_local(best.sides[0]),
            fmt_local(best.sides[1]),
            best.opposing.map_or_else(String::new, |o| format!(
                "以上对颌为轴向测距，三维 {}，相交面 {}。",
                fmt(o.signed),
                o.crossings
            )),
            if residual {
                "目标未全部满足，请复核双颌配准、邻牙和厚度。"
            } else {
                "请复核邻面分界和接触。"
            }
        );
        if let Some(warning) = shadow_warning {
            self.report.push_str(&warning);
        }
    }
}
