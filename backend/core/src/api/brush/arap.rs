//! Vertex-spokes ARAP on the immutable patch at the beginning of a drag.
//! Only the local rotations and right hand sides change with the handle pose.
use super::factor::Factor;
use glam::{DMat3, DQuat, DVec3};

struct Edge {
    a: usize,
    b: usize,
    weight: f64,
    rest: DVec3,
}

pub(in crate::api) struct Arap {
    rest: Vec<DVec3>,
    edges: Vec<Edge>,
    fixed: Vec<bool>,
    free: Vec<usize>,
    row: Vec<usize>,
    factor: Factor,
    guide: Vec<f64>,
}

// Retain storage, never poses. Each preview and the final solution use the
// same immutable patch even after a rejected motion or irregular sampling.
#[derive(Default)]
pub(super) struct Workspace {
    pub(super) x: Vec<DVec3>,
    rotations: Vec<DMat3>,
    rhs: Vec<DVec3>,
    fixed_rhs: Vec<DVec3>,
}

impl Arap {
    pub(in crate::api) fn new(
        rest: Vec<DVec3>,
        faces: &[[usize; 3]],
        mobility: &[f64],
        handles: &[bool],
    ) -> Result<Self, String> {
        Self::guided(rest, faces, mobility, handles, 0.)
    }

    /// Add an area-weighted pull toward the soft field on free vertices.
    /// At zero stiffness the ordinary unconstrained ARAP model is unchanged.
    pub(super) fn guided(
        rest: Vec<DVec3>,
        faces: &[[usize; 3]],
        mobility: &[f64],
        handles: &[bool],
        stiffness: f64,
    ) -> Result<Self, String> {
        let n = rest.len();
        if n == 0
            || !stiffness.is_finite()
            || stiffness < 0.
            || mobility.len() != n
            || handles.len() != n
            || rest.iter().any(|p| !p.is_finite())
            || mobility.iter().any(|m| !(0.0..=1.0).contains(m))
        {
            return Err("局部变形网格或约束无效".into());
        }
        let fixed: Vec<_> = mobility.iter().map(|&m| m == 0.).collect();
        let free: Vec<_> = (0..n).filter(|&i| !fixed[i] && !handles[i]).collect();
        let mut row = vec![usize::MAX; n];
        let mut guide = Vec::with_capacity(free.len());
        for (r, &i) in free.iter().enumerate() {
            row[i] = r;
        }

        // Same opposite-corner cotangents as dentcraft-mesh curvature.rs.
        // Sum both sides before clipping. Negative combined weights can make
        // a per-vertex rotation energy favour a reflection on obtuse fans.
        let mut contributions = Vec::with_capacity(faces.len() * 3);
        let mut area = vec![0.; n];
        for &[a, b, c] in faces {
            if a.max(b).max(c) >= n {
                return Err("局部变形三角面索引越界".into());
            }
            let ab = rest[b] - rest[a];
            let ac = rest[c] - rest[a];
            let twice = ab.cross(ac).length();
            if !twice.is_finite() || twice <= 1e-12 * ab.length_squared().max(ac.length_squared()) {
                continue;
            }
            for (i, j, k) in [(a, b, c), (b, c, a), (c, a, b)] {
                area[k] += twice / 6.;
                let cot = (rest[i] - rest[k]).dot(rest[j] - rest[k]) / twice;
                contributions.push(((i.min(j), i.max(j)), 0.5 * cot));
            }
        }
        contributions.sort_unstable_by_key(|v| v.0);
        let mut diagonal = vec![0.; free.len()];
        let mut lower = Vec::new();
        let mut edges = Vec::with_capacity(contributions.len() / 2);
        for group in contributions.chunk_by(|x, y| x.0 == y.0) {
            let (a, b) = group[0].0;
            let weight = group.iter().map(|v| v.1).sum::<f64>().clamp(0., 1e4);
            if weight == 0. {
                continue;
            }
            edges.push(Edge {
                a,
                b,
                weight,
                rest: rest[a] - rest[b],
            });
            for r in [row[a], row[b]] {
                if r != usize::MAX {
                    diagonal[r] += weight;
                }
            }
            if row[a] != usize::MAX && row[b] != usize::MAX {
                lower.push((row[b], row[a], -weight));
            }
        }
        for (r, &i) in free.iter().enumerate() {
            if diagonal[r] <= 0. {
                return Err("变形区有孤立或退化的顶点，请缩小范围或修复网格".into());
            }
            // Screened displacement penalty in protected transition bands.
            // Barycentric area makes the restraint independent of scan density.
            // The characteristic length at half mobility is 0.25 mm.
            let m = mobility[i];
            let penalty = area[i] * ((1. - m) / (0.25 * m)).powi(2);
            diagonal[r] += penalty.min(1e5 * diagonal[r]);
            // A weakly mobile vertex must prefer the fixed rest position.
            // Dirichlet handles and the halo are eliminated altogether.
            let pull = area[i] * m * m * stiffness;
            diagonal[r] += pull;
            guide.push(pull);
        }
        let factor = Factor::new(&diagonal, &lower)?;
        Ok(Self {
            rest,
            edges,
            fixed,
            free,
            row,
            factor,
            guide,
        })
    }

    fn rotations(&self, x: &[DVec3], out: &mut [DMat3]) {
        out.fill(DMat3::ZERO);
        for e in &self.edges {
            let y = (x[e.a] - x[e.b]) * e.weight;
            let h = DMat3::from_cols(y * e.rest.x, y * e.rest.y, y * e.rest.z);
            out[e.a] += h;
            out[e.b] += h;
        }
        for r in out {
            *r = proper_rotation(*r);
        }
    }

    /// Targets are absolute XYZ. On free vertices they seed the local solve
    /// and, for guided models, set the soft displacement in the global solve.
    pub(in crate::api) fn solve(
        &self,
        targets: &[DVec3],
        iterations: usize,
    ) -> Result<Vec<DVec3>, String> {
        let mut workspace = Workspace::default();
        self.solve_in(targets, iterations, &mut workspace)?;
        Ok(workspace.x)
    }

    pub(super) fn solve_in(
        &self,
        targets: &[DVec3],
        iterations: usize,
        workspace: &mut Workspace,
    ) -> Result<(), String> {
        if targets.len() != self.rest.len()
            || iterations == 0
            || targets.iter().any(|p| !p.is_finite())
        {
            return Err("局部变形目标或迭代次数无效".into());
        }
        let Workspace {
            x,
            rotations,
            rhs,
            fixed_rhs,
        } = workspace;
        x.clear();
        x.extend_from_slice(targets);
        for (i, p) in x.iter_mut().enumerate() {
            if self.fixed[i] {
                *p = self.rest[i];
            }
        }
        if self.free.is_empty() {
            return Ok(());
        }
        rotations.resize(x.len(), DMat3::ZERO);
        fixed_rhs.clear();
        fixed_rhs.extend(
            self.free
                .iter()
                .zip(&self.guide)
                .map(|(&i, &w)| (targets[i] - self.rest[i]) * w),
        );
        // The prescribed pose is constant across local-global iterations.
        for e in &self.edges {
            let (i, j) = (self.row[e.a], self.row[e.b]);
            if i != usize::MAX && j == usize::MAX {
                fixed_rhs[i] += (x[e.b] - self.rest[e.b]) * e.weight;
            } else if j != usize::MAX && i == usize::MAX {
                fixed_rhs[j] += (x[e.a] - self.rest[e.a]) * e.weight;
            }
        }
        for _ in 0..iterations {
            self.rotations(x, rotations);
            // Solve in displacement coordinates so large scanner origins
            // cancel out. Eliminate exact boundary and handle rows.
            rhs.clone_from(fixed_rhs);
            for e in &self.edges {
                let (i, j) = (self.row[e.a], self.row[e.b]);
                if i == usize::MAX && j == usize::MAX {
                    continue;
                }
                let rotated = (rotations[e.a] * e.rest + rotations[e.b] * e.rest) * 0.5;
                let d = (rotated - e.rest) * e.weight;
                if i != usize::MAX {
                    rhs[i] += d;
                }
                if j != usize::MAX {
                    rhs[j] -= d;
                }
            }
            self.factor.solve(rhs);
            let mut max_change = 0_f64;
            for (&i, &delta) in self.free.iter().zip(rhs.iter()) {
                let q = self.rest[i] + delta;
                if !q.is_finite() {
                    return Err("局部变形数值异常，未应用".into());
                }
                max_change = max_change.max(q.distance_squared(x[i]));
                x[i] = q;
            }
            if max_change < 1e-16 {
                break;
            }
        }
        Ok(())
    }
}

// One-sided Jacobi SVD of sum(w * current_edge * rest_edge^T). The two
// principal singular directions determine the closest proper rotation.
// Complete both frames by cross product to correct reflections on the
// smallest singular axis, even for an exactly planar one-ring.
fn proper_rotation(h: DMat3) -> DMat3 {
    let mut u = [h.x_axis, h.y_axis, h.z_axis];
    let mut v = [DVec3::X, DVec3::Y, DVec3::Z];
    for _ in 0..8 {
        let mut changed = false;
        for (i, j) in [(0, 1), (0, 2), (1, 2)] {
            let a = u[i].length_squared();
            let b = u[j].length_squared();
            let off = u[i].dot(u[j]);
            if off * off <= 1e-24 * a * b {
                continue;
            }
            let d = b - a;
            let t = 2. * off / (d + (d * d + 4. * off * off).sqrt().copysign(d));
            let c = 1. / (1. + t * t).sqrt();
            let s = t * c;
            for cols in [&mut u, &mut v] {
                let (x, y) = (cols[i], cols[j]);
                cols[i] = x * c - y * s;
                cols[j] = x * s + y * c;
            }
            changed = true;
        }
        if !changed {
            break;
        }
    }
    for (i, j) in [(0, 1), (0, 2), (1, 2)] {
        if u[i].length_squared() < u[j].length_squared() {
            u.swap(i, j);
            v.swap(i, j);
        }
    }
    let Some(x) = u[0].try_normalize() else {
        return DMat3::IDENTITY;
    };
    if u[1].length_squared() <= 1e-24 * u[0].length_squared() {
        // A single usable edge leaves twist unconstrained.
        return DMat3::from_quat(DQuat::from_rotation_arc(v[0], x));
    }
    let z = x.cross(u[1]).normalize();
    let left = DMat3::from_cols(x, z.cross(x), z);
    let right = DMat3::from_cols(v[0], v[1], v[0].cross(v[1]));
    left * right.transpose()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fan() -> (Vec<DVec3>, Vec<[usize; 3]>) {
        let mut points = vec![DVec3::new(0., 0., 1.4)];
        let mut faces = Vec::new();
        for r in 1..=4 {
            for i in 0..8 {
                let angle = (i as f64) * std::f64::consts::FRAC_PI_4;
                let radius = r as f64 * 0.4;
                points.push(DVec3::new(
                    radius * angle.cos(),
                    radius * angle.sin(),
                    1.4 / (1. + radius * radius),
                ));
                let a = 1 + (r - 1) * 8 + i;
                let b = 1 + (r - 1) * 8 + (i + 1) % 8;
                if r == 1 {
                    faces.push([0, a, b]);
                } else {
                    faces.extend([[a - 8, a, b], [a - 8, b, b - 8]]);
                }
            }
        }
        (points, faces)
    }

    #[test]
    fn positive_cotangents_and_fixed_override_on_a_reduced_patch() {
        let p = vec![DVec3::ZERO, 2. * DVec3::X, DVec3::Y];
        let model = Arap::new(
            p.clone(),
            &[[0, 1, 2], [0, 0, 1]],
            &[0., 1., 1.],
            &[true; 3],
        )
        .unwrap();
        assert_eq!(model.edges.len(), 2);
        assert_eq!(model.edges[0].weight, 0.25);
        assert_eq!(model.edges[1].weight, 1.);
        let mut q: Vec<_> = p.iter().map(|&v| v + DVec3::Z).collect();
        let out = model.solve(&q, 3).unwrap();
        q[0] = p[0];
        assert_eq!(out, q);
        assert!(Arap::new(p, &[[0, 0, 1]], &[0., 1., 1.], &[false; 3]).is_err());
    }

    #[test]
    fn proper_rotation_handles_flat_reflected_and_rank_one_fans() {
        let r = DMat3::from_rotation_x(2.7) * DMat3::from_rotation_y(-0.2);
        let basis = DMat3::from_rotation_z(1.3) * DMat3::from_rotation_x(0.9);
        for d in [0., 1e-8, 0.3, -0.5] {
            let h = r * basis * DMat3::from_diagonal(DVec3::new(7., 1., d)) * basis.transpose();
            let estimate = proper_rotation(h);
            assert!((estimate.determinant() - 1.).abs() < 1e-10);
            assert!(estimate.abs_diff_eq(r, 1e-9));
        }
        let one = proper_rotation(DMat3::from_cols(r.x_axis, DVec3::ZERO, DVec3::ZERO));
        assert!((one.x_axis - r.x_axis).length() < 1e-10);
        assert_eq!(proper_rotation(DMat3::ZERO), DMat3::IDENTITY);
    }

    #[test]
    fn rigid_motion_is_a_fixed_point_with_free_vertices() {
        let (mut p, faces) = fan();
        for v in &mut p {
            *v += DVec3::new(540., -260., 103.);
        }
        let mut handles = vec![false; p.len()];
        handles[25..].fill(true);
        let model = Arap::new(p.clone(), &faces, &vec![1.; p.len()], &handles).unwrap();
        let rotation = DMat3::from_rotation_y(1.2) * DMat3::from_rotation_z(-0.3);
        let pose: Vec<_> = p
            .iter()
            .map(|v| rotation * (*v - p[0]) + p[0] + DVec3::X)
            .collect();
        let out = model.solve(&pose, 10).unwrap();
        for (x, y) in out.iter().zip(pose) {
            assert!(x.distance(y) < 1e-10);
        }
    }

    #[test]
    fn guided_pull_tracks_transition_without_weakening_the_dirichlet_boundary() {
        let (p, faces) = fan();
        let mut m = vec![1.; p.len()];
        m[25..].fill(0.);
        let mut handles = vec![false; p.len()];
        handles[..9].fill(true);
        let mut target = p.clone();
        for (i, q) in target.iter_mut().enumerate() {
            // A broad shoulder, followed by a low outer ring.
            let t = [1., 1., 0.92, 0.12, 0.][i.div_ceil(8)];
            *q += DVec3::new(0.17, 0., 0.06) * t;
        }
        let plain = Arap::new(p.clone(), &faces, &m, &handles).unwrap();
        let guided = Arap::guided(p.clone(), &faces, &m, &handles, 2.).unwrap();
        let mut scratch = Workspace::default();
        guided.solve_in(&target, 10, &mut scratch).unwrap();
        let initial = scratch.x.clone();
        let memory = scratch.rotations.as_ptr();
        let error = |x: &[DVec3]| {
            (9..25)
                .map(|i| x[i].distance_squared(target[i]))
                .sum::<f64>()
        };
        assert!(error(&initial) < error(&plain.solve(&target, 10).unwrap()));
        assert_eq!(initial[..9], target[..9]);
        assert_eq!(initial[25..], p[25..]);
        guided.solve_in(&p, 2, &mut scratch).unwrap();
        guided.solve_in(&target, 10, &mut scratch).unwrap();
        assert_eq!(memory, scratch.rotations.as_ptr());
        assert_eq!(initial, scratch.x);
    }

    // Measure both directed residuals for each undirected edge at the
    // optimal rotations. All non-Dirichlet vertices here have mobility 1.
    fn energy(model: &Arap, x: &[DVec3]) -> f64 {
        let mut rotations = vec![DMat3::IDENTITY; x.len()];
        model.rotations(x, &mut rotations);
        model
            .edges
            .iter()
            .map(|e| {
                let d = x[e.a] - x[e.b];
                e.weight
                    * (d.distance_squared(rotations[e.a] * e.rest)
                        + d.distance_squared(rotations[e.b] * e.rest))
            })
            .sum()
    }

    #[test]
    fn locked_margin_cusp_rigidity_iteration_and_repeatability() {
        let (p, faces) = fan();
        let mut m = vec![1.; p.len()];
        m[25..].fill(0.);
        let mut handles = vec![false; p.len()];
        handles[..9].fill(true);
        let model = Arap::new(p.clone(), &faces, &m, &handles).unwrap();
        let mut target = p.clone();
        // Start from the same smooth falloff used for a drag preview rather
        // than comparing against a discontinuity at the edge of the handle.
        for (i, q) in target.iter_mut().enumerate() {
            let ring = i.div_ceil(8) as f64;
            let t = ((4. - ring) / 3.).clamp(0., 1.);
            let moved =
                p[0] + DMat3::from_rotation_x(0.18) * (*q - p[0]) + DVec3::new(0.2, 0., 0.08);
            *q = q.lerp(moved, t * t * (3. - 2. * t));
        }
        let first = model.solve(&target, 1).unwrap();
        let refined = model.solve(&target, 10).unwrap();
        assert_eq!(&refined[..9], &target[..9]);
        assert_eq!(&refined[25..], &p[25..]);
        assert!(refined[9].distance(p[9]) > 0.01);
        assert!(energy(&model, &refined) < energy(&model, &first));
        assert!(energy(&model, &first) < energy(&model, &target));
        for i in 1..9 {
            assert!((refined[0].distance(refined[i]) - p[0].distance(p[i])).abs() < 1e-11);
        }
        let _ = model.solve(&p, 3).unwrap();
        assert_eq!(refined, model.solve(&target, 10).unwrap());
        m[9] = 0.05;
        let restrained = Arap::new(p.clone(), &faces, &m, &handles)
            .unwrap()
            .solve(&target, 10)
            .unwrap();
        assert!(restrained[9].distance(p[9]) < 0.05 * refined[9].distance(p[9]));
    }
}
