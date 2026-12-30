//! Conservative fitting for a selected patch of a continuous scan.
//! Compare complete certified builds. Never nudge the lining or accept an unchecked mesh.
use super::*;

mod flanks;
pub(super) use flanks::LocalFlank;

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
    proximal: Option<f64>,
    sides: [Option<f64>; 2],
    total: f64,
}

impl Score {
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
    pub(super) fn clearance_template(
        &self,
        template: &TriMesh,
        cervical: &[u32],
        pose: CrownPlacement,
        contact: f64,
    ) -> TriMesh {
        let mut out = template.clone();
        let (Some(opp), Some(bvh)) = (&self.scans[2], self.scan_bvh(2)) else {
            return out;
        };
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
                let v0 = pose.origin + ray;
                let block = self.process.block;
                let local = self
                    .shoulder
                    .iter()
                    .filter_map(|&q| {
                        let off = q - v0;
                        let side = (q - pose.origin).dot(x) * delta.x.signum();
                        // Sample the obstruction along the *whole* insertion
                        // ray. A point above this level blocks all lower
                        // levels, a point below only its immediate collar.
                        let h = off.dot(z);
                        let d = off.dot(y).powi(2) + (if block { h.min(0.) } else { h }).powi(2);
                        (side > 0. && d < 4.).then_some(side + d * 0.08)
                    })
                    .fold(f64::INFINITY, f64::min);
                if local.is_finite() {
                    // The initial radial projection also lowers axial height.
                    // Re-evaluate the bound at that lower point to avoid
                    // placing the surface inside a flared adjacent wall.
                    let mut t = ((local - contact) / delta.x.abs()).clamp(0.31, 1.);
                    if t < 1. && block {
                        for _ in 0..2 {
                            let at = pose.origin + ray * t;
                            let end = self
                                .shoulder
                                .iter()
                                .filter_map(|&p| {
                                    let q = p - at;
                                    let side = (p - pose.origin).dot(x) * delta.x.signum();
                                    let d = q.dot(y).powi(2) + q.dot(z).min(0.).powi(2);
                                    (side > 0. && d < 2.25).then_some(side + d * 0.08)
                                })
                                .fold(local, f64::min);
                            t = t.min((end - contact) / delta.x.abs());
                        }
                    }
                    factor = factor.min(t);
                }
            }
            let goal = self.contacts.occlusal_clearance;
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
            *p = center + (*p - center) * f;
        }
        out
    }

    pub(super) fn fit_patch(
        &mut self,
        inner: &InnerSurface,
        params: &BuildParams,
        crown: &mut Crown,
        automatic: Option<(Fdi, &mut TriMesh, &[u32], &mut CrownPlacement)>,
        close_excess: bool,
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
            let outer = &candidate.mesh.positions[offset..];
            let mut gap: Option<f64> = None;
            let mut overlap = 0.;
            if let Some((opp, bvh, plane)) = &other {
                for &p in outer {
                    let back = p.dot(dir) - plane;
                    let Some(hit) = bvh.raycast(opp, p - dir * back, dir) else {
                        continue;
                    };
                    let signed = hit.t - back;
                    gap = Some(gap.map_or(signed, |old| old.min(signed)));
                    overlap += (clearance - signed).max(0.).powi(2);
                }
            }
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
                + (overlap / outer.len() as f64).sqrt()
                + proximal.map_or(0., |d| (d - target).abs());
            Score {
                gap,
                proximal,
                // Before seating, a template may overlap a neighbour by
                // more than the local contact band. Compare measured sides
                // only once both placement and initial relief are complete.
                sides: [None; 2],
                total,
            }
        };
        let mut best = score(crown);
        if let Some((_, template, cervical, pose)) = automatic
            && best.total > 0.005
        {
            let fitted = self.clearance_template(template, cervical, *pose, target);
            if let Ok(valid) = build_crown(inner, &fitted, cervical, *pose, params) {
                let trial = score(&valid);
                if trial.total + 0.0001 < best.total
                    && trial.gap.unwrap_or(f64::NEG_INFINITY).min(clearance)
                        >= best.gap.unwrap_or(f64::NEG_INFINITY).min(clearance) - 0.0005
                    && (best.proximal.is_none() || trial.proximal.is_some())
                {
                    *crown = valid;
                    best = trial;
                    let mut chosen = fitted;
                    // A larger template clearance reduces width. Use measured signed
                    // error as feedback and only retain certified improvements.
                    let mut contact = target;
                    let mut slope = 1.0;
                    for _ in 0..3 {
                        let Some(gap) = best.proximal else {
                            break;
                        };
                        if (gap - target).abs() < 0.0005 {
                            break;
                        }
                        let correction = ((target - gap) / slope).clamp(-0.4, 0.4);
                        contact += correction;
                        let refined = self.clearance_template(template, cervical, *pose, contact);
                        let Ok(next) = build_crown(inner, &refined, cervical, *pose, params) else {
                            break;
                        };
                        let s = score(&next);
                        let (Some(prox), Some(occl)) = (s.proximal, s.gap) else {
                            break;
                        };
                        if s.total >= best.total
                            || occl.min(clearance)
                                < best.gap.unwrap_or(clearance).min(clearance) - 0.0005
                        {
                            break;
                        }
                        slope = ((prox - gap) / correction).clamp(0.35, 2.);
                        *crown = next;
                        best = s;
                        chosen = refined;
                    }
                    *template = chosen;
                }
            }
        }
        best.sides = self.local_gaps(&crown.mesh, offset);
        // An unsegmented arch has a second, independent measurement: the
        // vertical antagonist envelope. Require both measurements to pass.
        if close_excess
            && let Some((candidate, _, next_gap, retract)) = self.gap_candidate(
                crown,
                &crown.mesh,
                inner,
                params,
                &self.contacts,
                (best.gap, self.shadow_gap),
            )
            && let next = (Score {
                sides: self.local_gaps(&candidate.mesh, offset),
                ..score(&candidate)
            })
            && next.preserves_flanks(best, target)
            && let (Some(before), Some(after)) = (best.gap, next.gap)
            && after >= clearance
            && (after < before || retract)
            && best.proximal.is_none_or(|old| {
                next.proximal
                    .is_some_and(|p| (p - target).abs() <= (old - target).abs().max(0.0005))
            })
        {
            *crown = candidate;
            self.shadow_gap = next_gap;
            best = next;
        }
        let fmt = |v: Option<f64>| v.map_or_else(|| "无读数".to_owned(), |d| format!("{d:.3} mm"));
        let residual = best.gap.is_none_or(|d| (d - clearance).abs() >= 0.0005)
            || best.proximal.is_none_or(|d| (d - target).abs() > 0.0005)
            || best
                .sides
                .iter()
                .any(|v| v.is_none_or(|d| (d - target).abs() > 0.0005));
        self.report = format!(
            "局部扫描 · 邻面估计 {}（目标 {target:.3} mm）· 对颌 {}（目标 {clearance:.3} mm）。开放邻面估计近中 {}，远中 {}。{}",
            fmt(best.proximal),
            fmt(best.gap),
            fmt(best.sides[0]),
            fmt(best.sides[1]),
            if residual {
                "目标未全部满足，请复核双颌配准、邻牙和厚度。"
            } else {
                "请复核邻面分界和接触。"
            }
        );
    }
}
