//! Conservative fitting for a manually selected patch of a continuous scan.
//! Compare complete certified builds. Never nudge the lining or accept an unchecked mesh.
use super::*;

struct Neighbourhood {
    tangent: DVec3,
    samples: Vec<DVec3>,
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
    for &p in &patch.positions {
        let q = p - center;
        let v = q - z * q.dot(z);
        if q.dot(z) < top * 0.68 || v.length() < r * 1.14 || v.length() > 2.3 * r {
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
    let (a, b) = (extent(x), extent(-x));
    let samples: Vec<_> = pts
        .into_iter()
        .filter(|(_, v)| v.dot(x) > a + 0.12 || -v.dot(x) > b + 0.12)
        .map(|(p, _)| p)
        .collect();
    (samples.len() >= 24).then_some(Neighbourhood {
        tangent: x,
        samples,
    })
}

#[derive(Clone, Copy)]
struct Score {
    gap: Option<f64>,
    proximal: Option<f64>,
    total: f64,
}

impl Prescription {
    pub(super) fn set_local_frame(&mut self, patch: &TriMesh, inner: &InnerSurface, fdi: Fdi) {
        self.patch_axis = None;
        self.shoulder.clear();
        if self.local
            && let Some(n) = neighbourhood(patch, inner)
        {
            self.patch_axis = Some(if matches!(fdi.quadrant(), 2 | 4) {
                -n.tangent
            } else {
                n.tangent
            });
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
        let Some(opp) = &self.scans[2] else {
            return out;
        };
        let bvh = Bvh::build(opp);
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
                let local = self
                    .shoulder
                    .iter()
                    .filter_map(|&q| {
                        let off = q - v0;
                        let side = (q - pose.origin).dot(x) * delta.x.signum();
                        let d = off.dot(y).powi(2) + off.dot(z).powi(2);
                        (side > 0. && d < 2.25).then_some(side + d * 0.16)
                    })
                    .fold(f64::INFINITY, f64::min);
                factor = factor.min((local - contact) / delta.x.abs());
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
                    let room = cp.distance - goal - 0.045;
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
    ) {
        let offset = inner.mesh.positions.len();
        // Jaw motion and static inspection measure the opposing envelope along
        // the scan's vertical axis, even if an oblique insertion axis was chosen.
        let dir = if inner.axis.z < 0. {
            -DVec3::Z
        } else {
            DVec3::Z
        };
        let other = self.scans[2].as_ref().map(|mesh| {
            let plane = mesh
                .positions
                .iter()
                .map(|p| p.dot(dir))
                .fold(f64::INFINITY, f64::min)
                - 1.;
            (mesh, Bvh::build(mesh), plane)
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
        let fmt = |v: Option<f64>| v.map_or_else(|| "无读数".to_owned(), |d| format!("{d:.3} mm"));
        let residual = best.gap.is_none_or(|d| d < clearance - 0.0005)
            || best.proximal.is_none_or(|d| (d - target).abs() > 0.0005);
        self.report = format!(
            "局部扫描 · 邻面估计 {}（目标 {target:.3} mm）· 对颌 {}（目标 {clearance:.3} mm）。{}",
            fmt(best.proximal),
            fmt(best.gap),
            if residual {
                "目标未全部满足，请复核双颌配准、邻牙和厚度。"
            } else {
                "请复核未分割的邻面。"
            }
        );
    }
}
