//! The cervical curve is fixed for a brush surface. Group adjacent segments
//! in spatial boxes once. When a query is outside the requested band the
//! precise distance is irrelevant (the mask or thickness ramp is saturated).
use super::DVec3;
use crate::api::BuildParams;

struct Block {
    lo: DVec3,
    hi: DVec3,
    edges: Vec<(DVec3, DVec3)>,
}
pub(in crate::api) struct MarginBand(Vec<Block>);

impl MarginBand {
    pub(in crate::api) fn new(line: &[DVec3]) -> Self {
        let mut blocks = vec![];
        for (k, part) in line.chunks(16).enumerate() {
            let mut lo = part[0];
            let mut hi = part[0];
            let mut edges = Vec::with_capacity(part.len());
            for (j, &a) in part.iter().enumerate() {
                let b = line[(k * 16 + j + 1) % line.len()];
                lo = lo.min(b);
                hi = hi.max(b);
                edges.push((a, b - a));
            }
            blocks.push(Block { lo, hi, edges });
        }
        Self(blocks)
    }

    pub(in crate::api) fn distance(&self, p: DVec3, band: f64) -> f64 {
        let mut d2 = f64::INFINITY;
        for block in &self.0 {
            let delta = (block.lo - p).max(p - block.hi).max(DVec3::ZERO);
            if delta.length_squared() > (band * band).min(d2) + 1e-12 {
                continue;
            }
            for &(a, edge) in &block.edges {
                let t = ((p - a).dot(edge) / edge.length_squared().max(1e-18)).clamp(0., 1.);
                d2 = d2.min(p.distance_squared(a + edge * t));
            }
        }
        d2.sqrt()
    }

    pub(in crate::api) fn required(
        &self,
        params: &BuildParams,
        p: DVec3,
        n: DVec3,
        axis: DVec3,
        margin: &[DVec3],
    ) -> f64 {
        // Use the same DentCraft formula. Its distance to an empty set is
        // infinity, giving exactly the full wall target outside the ramp.
        let within = self.0.iter().any(|b| {
            (b.lo - p).max(p - b.hi).max(DVec3::ZERO).length_squared()
                <= params.thickness_ramp.powi(2) + 1e-12
        });
        params.required_thickness(p, n, axis, if within { margin } else { &[] })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::point_polyline_distance;
    #[test]
    fn band_matches_exact_curve_at_wraparound_offsets_and_in_the_thickness_ramp() {
        let curve: Vec<_> = (0..257)
            .map(|i| {
                let t = std::f64::consts::TAU * i as f64 / 257.;
                DVec3::new(4. * t.cos(), 3. * t.sin(), (4. * t).cos() * 0.7)
            })
            .collect();
        let band = MarginBand::new(&curve);
        let params = BuildParams::new(1.2, 0.55);
        for (i, &v) in curve.iter().enumerate() {
            for d in [0., 0.02, 0.29, 0.81, 1.00001, 1.7, 3.] {
                let p = v.lerp(curve[(i + 1) % curve.len()], 0.44) + DVec3::Z * d;
                let exact = point_polyline_distance(p, &curve);
                for r in [0.25, 0.75, 1.0] {
                    assert_eq!(band.distance(p, r).min(r), exact.min(r));
                }
                let n = DVec3::new(0., 0.98, 0.2);
                assert_eq!(
                    band.required(&params, p, n, DVec3::Z, &curve),
                    params.required_thickness(p, n, DVec3::Z, &curve)
                );
            }
        }
    }
}
