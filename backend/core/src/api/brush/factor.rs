//! Sparse LDLᵀ for the Dirichlet-reduced ARAP system. During factorisation
//! each live row stores its Schur-complement neighbours. Once eliminated,
//! only the corresponding column of unit-lower L and the pivot survive.
use glam::DVec3;
use std::collections::{BTreeMap, BTreeSet};

// Bound both storage and clique work before processing a pathological patch.
// The fill budget includes the already frozen columns and both directions
// of a live edge count as one. No dense fallback in the browser worker.
const MAX_VARIABLES: usize = 32_768;
const MAX_EDGES: usize = 524_288;
const MAX_UPDATES: usize = 8_000_000;
const TOO_LARGE: &str = "局部变形范围过大或连接过密，请减小半径";
const SINGULAR: &str = "局部变形系统缺少稳定约束，请调整半径或固定区域";

struct Column {
    pivot: usize,
    inverse: f64,
    entries: std::ops::Range<usize>,
}

pub(super) struct Factor {
    columns: Vec<Column>,
    lower: Vec<(usize, f64)>,
}

impl Factor {
    /// Strict lower triangle, once per edge. The original vertex labels
    /// remain in the factor so solves need no permutation or workspace.
    pub(super) fn new(diagonal: &[f64], lower: &[(usize, usize, f64)]) -> Result<Self, String> {
        let n = diagonal.len();
        if n > MAX_VARIABLES || lower.len() > MAX_EDGES {
            return Err(TOO_LARGE.into());
        }
        if diagonal.iter().any(|d| !d.is_finite() || *d <= 0.) {
            return Err(SINGULAR.into());
        }
        let mut d = diagonal.to_vec();
        let mut rows = vec![BTreeMap::new(); n];
        for &(i, j, a) in lower {
            if i >= n || j >= i || !a.is_finite() || rows[i].insert(j, a).is_some() {
                return Err("局部变形矩阵的下三角索引、权重或重复项无效".into());
            }
            rows[j].insert(i, a);
        }
        // Exact minimum degree. Break ties by vertex index for a reproducible
        // ordering even if input faces or matrix triplets arrive shuffled.
        let mut degrees: BTreeSet<_> = rows
            .iter()
            .enumerate()
            .map(|(i, row)| (row.len(), i))
            .collect();
        let mut columns = Vec::with_capacity(n);
        let mut entries = Vec::with_capacity(lower.len());
        let mut edges = lower.len();
        let mut budget = MAX_UPDATES;
        let mut neighbors = Vec::new();
        while let Some((degree, p)) = degrees.pop_first() {
            budget = budget
                .checked_sub(degree * degree.saturating_sub(1) / 2)
                .ok_or(TOO_LARGE)?;
            let pivot = d[p];
            // Relative to the local original diagonal. Never regularise a
            // floating component silently or divide by a near-zero pivot.
            if !pivot.is_finite()
                || pivot <= 128. * f64::EPSILON * diagonal[p]
                || !pivot.recip().is_finite()
            {
                return Err(SINGULAR.into());
            }
            let start = entries.len();
            neighbors.clear();
            neighbors.extend(std::mem::take(&mut rows[p]));
            for &(i, _) in &neighbors {
                degrees.remove(&(rows[i].len(), i));
                rows[i].remove(&p);
            }
            // Rank-one Schur update on the current clique. Compute each
            // coefficient just once so both copies are bitwise symmetric.
            for (slot, &(i, a)) in neighbors.iter().enumerate() {
                let l = a / pivot;
                if !l.is_finite() {
                    return Err(SINGULAR.into());
                }
                entries.push((i, l));
                d[i] -= l * a;
                for &(j, b) in &neighbors[..slot] {
                    let value = rows[i].entry(j).or_insert_with(|| {
                        edges += 1;
                        0.
                    });
                    if edges > MAX_EDGES {
                        return Err(TOO_LARGE.into());
                    }
                    *value -= l * b;
                    let updated = *value;
                    rows[j].insert(i, updated);
                }
            }
            for &(i, _) in &neighbors {
                degrees.insert((rows[i].len(), i));
            }
            columns.push(Column {
                pivot: p,
                inverse: pivot.recip(),
                entries: start..entries.len(),
            });
        }
        Ok(Self {
            columns,
            lower: entries,
        })
    }

    /// Solve all three coordinates together, repeatedly, without allocation.
    pub(super) fn solve(&self, rhs: &mut [DVec3]) {
        assert_eq!(rhs.len(), self.columns.len());
        for col in &self.columns {
            let v = rhs[col.pivot];
            for &(row, l) in &self.lower[col.entries.clone()] {
                rhs[row] -= v * l;
            }
            // Later columns no longer touch this pivot, so fold D⁻¹ into
            // forward substitution after using the unscaled value above.
            rhs[col.pivot] = v * col.inverse;
        }
        for col in self.columns.iter().rev() {
            let mut v = rhs[col.pivot];
            for &(row, l) in &self.lower[col.entries.clone()] {
                v -= rhs[row] * l;
            }
            rhs[col.pivot] = v;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sparse_grid_reuses_factor_for_distinct_xyz_and_matches_residual() {
        let side = 32;
        let n = side * side;
        let mut diagonal = vec![0.; n];
        let mut edges = Vec::new();
        for i in 0..n {
            for (j, w) in [
                (i.checked_sub(side), 0.7),
                ((i % side > 0).then(|| i - 1), 1.2),
            ] {
                if let Some(j) = j {
                    diagonal[i] += w;
                    diagonal[j] += w;
                    edges.push((i, j, -w));
                }
            }
            if i % side == 0 || i % side == side - 1 {
                diagonal[i] += 1.;
            }
        }
        let factor = Factor::new(&diagonal, &edges).unwrap();
        assert!(factor.lower.len() > edges.len());
        assert!(factor.lower.len() < n * 24);
        for t in [0., 1.4, -3.5] {
            let rhs: Vec<_> = (0..n)
                .map(|i| {
                    let u = i as f64;
                    DVec3::new(t + u.sin(), (u * t).cos(), t * u / 100.)
                })
                .collect();
            let mut x = rhs.clone();
            factor.solve(&mut x);
            let mut residual: Vec<_> = (0..n).map(|i| x[i] * diagonal[i] - rhs[i]).collect();
            for &(i, j, a) in &edges {
                residual[i] += x[j] * a;
                residual[j] += x[i] * a;
            }
            assert!(residual.iter().all(|r| r.length() < 1e-9));
        }
    }

    #[test]
    fn disconnected_diagonal_and_empty_problem() {
        let f = Factor::new(&[2., 4.], &[]).unwrap();
        let mut xyz = [DVec3::X, DVec3::Y];
        f.solve(&mut xyz);
        assert_eq!(xyz, [DVec3::X * 0.5, DVec3::Y * 0.25]);
        Factor::new(&[], &[]).unwrap().solve(&mut []);
    }

    #[test]
    fn malformed_or_unanchored_matrix_is_rejected() {
        for d in [f64::NAN, f64::INFINITY, 0., -1.] {
            assert!(Factor::new(&[d], &[]).is_err());
        }
        for edge in [
            (1, 0, -1.),
            (1, 0, 2.),
            (2, 0, 1.),
            (1, 1, 1.),
            (0, 1, 1.),
            (1, 0, f64::NAN),
        ] {
            assert!(Factor::new(&[1., 1.], &[edge]).is_err());
        }
        assert!(Factor::new(&[1., 1.], &[(1, 0, -0.1); 2]).is_err());
        assert!(Factor::new(&vec![1.; MAX_VARIABLES + 1], &[]).is_err());
    }
}
