//! Coarse moving handles and a fixed rim drive the original indexed surface.
//! Smooth compact radial interpolation changes displacement only (detail stays
//! on the original vertices). Geodesic support and masks are applied by Surface.
use super::{DVec3, Stamp, Surface, TriMesh, Walk};

/// One pull is defined on material points of the mesh at pointer-down. The
/// scalar basis is independent of cursor displacement. Never reuse this for
/// another hit, another stroke, a topology change or a new mask.
pub(super) struct Pull {
    pick: (u32, DVec3),
    settings: (f64, f64, f64, bool),
    gains: Vec<(u32, f64)>,
}

impl Surface {
    pub(super) fn radial_pull(
        &mut self,
        mesh: &TriMesh,
        stamp: &Stamp,
        stroke: bool,
    ) -> Vec<(u32, DVec3, DVec3)> {
        let settings = (
            stamp.radius,
            stamp.strength,
            stamp.profile.hardness,
            stamp.profile.smoothstep,
        );
        let reuse = stroke
            && self
                .pull
                .as_ref()
                .is_some_and(|p| Some(p.pick) == stamp.profile.pick && p.settings == settings);
        let mut fresh = Vec::new();
        if !reuse {
            self.pull = None;
            let Some((center, axis)) = self.select(mesh, stamp) else {
                return vec![];
            };
            let mut active = self.active_vertices(stamp, axis);
            let field = Field::fit(mesh, &active, &self.walk, center, axis, stamp.radius);
            field.lift(mesh, &mut active, center, stamp.radius);
            if let Some(pick) = stamp.profile.pick.filter(|_| stroke) {
                self.pull = Some(Pull {
                    pick,
                    settings,
                    gains: active,
                });
            } else {
                fresh = active;
            }
        }
        let gains = self.pull.as_ref().map_or(&fresh, |p| &p.gains);
        let mut moves: Vec<_> = gains
            .iter()
            .filter_map(|&(id, w)| {
                let p = mesh.positions[id as usize];
                let q = p + stamp.delta * w;
                (q.distance(p) > 1e-7).then_some((id, p, q))
            })
            .collect();
        self.limit_step(mesh, &mut moves);
        moves
    }
}

fn kernel(t: f64) -> f64 {
    (1. - t).max(0.).powi(4) * (4. * t + 1.)
}

pub(super) struct Field {
    nodes: Vec<DVec3>,
    coefficients: Vec<f64>,
    scale: f64,
}

impl Field {
    pub fn fit(
        mesh: &TriMesh,
        active: &[(u32, f64)],
        walk: &Walk,
        center: DVec3,
        axis: DVec3,
        radius: f64,
    ) -> Self {
        Self::fit_core(mesh, active, walk, center, axis, radius, 0.25)
    }

    // The deform tool places the inner constraints at the user's handle rim.
    // Standalone radial pulls use the original quarter-radius handles.
    pub(super) fn fit_core(
        mesh: &TriMesh,
        active: &[(u32, f64)],
        walk: &Walk,
        center: DVec3,
        axis: DVec3,
        radius: f64,
        core: f64,
    ) -> Self {
        // Sample actual points along tangent sectors on the picked connected
        // component. Even at high density solve at most a 13 x 13 system.
        let axis = axis.try_normalize().unwrap_or(DVec3::Z);
        let u = axis.any_orthonormal_vector();
        let v = axis.cross(u);
        let mut handles = [None; 12];
        for &(i, _) in active {
            let p = mesh.positions[i as usize];
            let t = walk.distance[i as usize] / radius;
            let d = p - center;
            let (start, count, target) = if (t - core).abs() <= 0.11 {
                (0, 4, core)
            } else if t >= 0.72_f64.max(core + 0.15) && t <= 1. {
                (4, 8, 0.94)
            } else {
                continue;
            };
            let theta = d.dot(v).atan2(d.dot(u)).rem_euclid(std::f64::consts::TAU);
            let sector = theta * count as f64 / std::f64::consts::TAU;
            let k = start + sector.round() as usize % count;
            let score = (t - target).abs() + 0.14 * (sector - sector.round()).abs();
            if handles[k].is_none_or(|(s, _)| score < s) {
                handles[k] = Some((score, p));
            }
        }
        let mut nodes = vec![center];
        let mut gains = vec![1.];
        for (i, sample) in handles.into_iter().enumerate() {
            if let Some((_, p)) = sample
                && nodes.iter().all(|q| p.distance(*q) > 0.08 * radius)
            {
                nodes.push(p);
                gains.push(if i < 4 { 1. } else { 0. });
            }
        }
        Self::solve(nodes, gains, radius * 1.25)
    }

    fn solve(nodes: Vec<DVec3>, mut gains: Vec<f64>, scale: f64) -> Self {
        // Regularized Cholesky solve for the positive definite Wendland C2 kernel.
        let n = nodes.len();
        let mut l = vec![0.; n * n];
        for i in 0..n {
            for j in 0..=i {
                let mut a = kernel(nodes[i].distance(nodes[j]) / scale);
                for k in 0..j {
                    a -= l[i * n + k] * l[j * n + k];
                }
                l[i * n + j] = if i == j {
                    (a + 1e-9).sqrt()
                } else {
                    a / l[j * n + j]
                };
            }
            for j in 0..i {
                gains[i] -= l[i * n + j] * gains[j];
            }
            gains[i] /= l[i * n + i];
        }
        for i in (0..n).rev() {
            for j in i + 1..n {
                gains[i] -= l[j * n + i] * gains[j];
            }
            gains[i] /= l[i * n + i];
        }
        Self {
            nodes,
            coefficients: gains,
            scale,
        }
    }

    /// Two-level displacement on dense patches. Sample only occupied coarse
    /// lattice corners, then lift that smooth field onto fine material points.
    /// Fine XYZ residuals are kept exactly. Geodesic weights, manual locks,
    /// thickness, inversion and collision tests remain full-resolution.
    pub(super) fn lift(
        &self,
        mesh: &TriMesh,
        active: &mut [(u32, f64)],
        center: DVec3,
        radius: f64,
    ) {
        if active.len() < 4096 {
            for (id, w) in active {
                *w *= self.evaluate(mesh.positions[*id as usize]);
            }
            return;
        }
        const N: usize = 34;
        let step = radius / 16.;
        let origin = center - DVec3::splat(radius);
        let mut samples = vec![f64::NAN; N * N * N];
        for (id, w) in active {
            let p = mesh.positions[*id as usize];
            let x = (p - origin) / step;
            let ijk = x.floor().clamp(DVec3::ZERO, DVec3::splat(32.));
            let t = (x - ijk).clamp(DVec3::ZERO, DVec3::ONE);
            let base = ijk.x as usize + N * (ijk.y as usize + N * ijk.z as usize);
            let mut value = 0.;
            for j in 0..8 {
                let (a, b, c) = (j & 1, (j >> 1) & 1, j >> 2);
                let slot = &mut samples[base + a + N * (b + N * c)];
                if slot.is_nan() {
                    let corner = ijk + DVec3::new(a as f64, b as f64, c as f64);
                    *slot = self.raw(origin + step * corner);
                }
                value += *slot * [1. - t.x, t.x][a] * [1. - t.y, t.y][b] * [1. - t.z, t.z][c];
            }
            *w *= value.clamp(0., 1.);
        }
    }

    fn evaluate(&self, p: DVec3) -> f64 {
        self.raw(p).clamp(0., 1.)
    }

    fn raw(&self, p: DVec3) -> f64 {
        self.nodes
            .iter()
            .zip(&self.coefficients)
            .map(|(q, gain)| gain * kernel(p.distance(*q) / self.scale))
            .sum::<f64>()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dense_lift_preserves_detail_and_locked_vertices() {
        let f = Field::solve(
            vec![DVec3::ZERO, DVec3::X * 0.25, DVec3::X],
            vec![1., 1., 0.],
            1.25,
        );
        let points = (0..10000)
            .map(|i| {
                let x = (i % 100) as f64 / 100. - 0.5;
                let y = (i / 100) as f64 / 100. - 0.5;
                DVec3::new(x, y, 0.03 * (x * 25.).sin() * (y * 12.).cos())
            })
            .collect();
        let m = TriMesh::new(points, vec![]);
        let mut gains: Vec<_> = (0..10000)
            .map(|i| (i, if i % 3 == 0 { 0. } else { 1. }))
            .collect();
        f.lift(&m, &mut gains, DVec3::ZERO, 1.);
        for (i, w) in gains {
            if i % 3 == 0 {
                assert_eq!(w, 0.);
            } else {
                assert!((w - f.evaluate(m.positions[i as usize])).abs() < 0.015);
            }
        }
    }
    #[test]
    fn movable_core_fixed_rim_and_compact_support() {
        let f = Field::solve(
            vec![DVec3::ZERO, DVec3::X * 0.25, DVec3::X],
            vec![1., 1., 0.],
            1.25,
        );
        assert!(f.evaluate(DVec3::ZERO) > 0.99999);
        assert!(f.evaluate(DVec3::X * 0.25) > 0.99999);
        assert!(f.evaluate(DVec3::X) < 1e-7);
        assert!(f.evaluate(DVec3::X * 0.55) > 0.1);
        assert_eq!(f.evaluate(DVec3::Y * 2.), 0.);
    }
}
