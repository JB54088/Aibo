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

type Entry = (usize, f64);

// Most patch rows are short, and an elimination adds an entire sorted
// clique to each one. Merge it in a single sequential pass. An exceptional
// hub (e.g. a fan with thousands of spokes) keeps a tree instead, so deleting
// many degree-one neighbours does not copy the whole hub each time.
enum Row {
    Packed(Vec<Entry>),
    Hub(BTreeMap<usize, f64>),
}

impl Row {
    const MAX_PACKED: usize = 192;

    fn from_map(row: BTreeMap<usize, f64>) -> Self {
        if row.len() > Self::MAX_PACKED {
            Self::Hub(row)
        } else {
            Self::Packed(row.into_iter().collect())
        }
    }

    fn len(&self) -> usize {
        match self {
            Self::Packed(row) => row.len(),
            Self::Hub(row) => row.len(),
        }
    }

    fn take(&mut self) -> Vec<Entry> {
        match self {
            Self::Packed(row) => std::mem::take(row),
            Self::Hub(row) => std::mem::take(row).into_iter().collect(),
        }
    }

    fn eliminate(
        &mut self,
        pivot: usize,
        slot: usize,
        column: &[(usize, f64, f64)],
        scratch: &mut Vec<Entry>,
    ) {
        let (i, a, l) = column[slot];
        // Always divide the larger index by the pivot, exactly as in the
        // lower triangle. This keeps both copies bitwise identical.
        let product = |j, b, r| if j < i { l * b } else { r * a };
        match self {
            Self::Packed(row) => {
                scratch.clear();
                let mut k = 0;
                for &(j, b, r) in column {
                    if j == i {
                        continue;
                    }
                    while k < row.len() && row[k].0 < j {
                        if row[k].0 != pivot {
                            scratch.push(row[k]);
                        }
                        k += 1;
                    }
                    let mut x = 0.;
                    if k < row.len() && row[k].0 == j {
                        x = row[k].1;
                        k += 1;
                    }
                    scratch.push((j, x - product(j, b, r)));
                }
                scratch.extend(row[k..].iter().copied().filter(|&(j, _)| j != pivot));
                if scratch.len() > Self::MAX_PACKED {
                    *self = Self::Hub(scratch.drain(..).collect());
                } else {
                    std::mem::swap(row, scratch);
                }
            }
            Self::Hub(row) => {
                row.remove(&pivot);
                for &(j, b, r) in column {
                    if j != i {
                        *row.entry(j).or_insert(0.) -= product(j, b, r);
                    }
                }
            }
        }
    }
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
        let mut rows: Vec<_> = rows.into_iter().map(Row::from_map).collect();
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
        let mut scratch = Vec::new();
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
            for (i, a) in rows[p].take() {
                let l = a / pivot;
                if !l.is_finite() {
                    return Err(SINGULAR.into());
                }
                neighbors.push((i, a, l));
                entries.push((i, l));
                d[i] -= l * a;
            }
            let mut added = 0;
            for (slot, &(i, _, _)) in neighbors.iter().enumerate() {
                let old = rows[i].len();
                rows[i].eliminate(p, slot, &neighbors, &mut scratch);
                let new = rows[i].len();
                // Removing the pivot freezes one edge. Each newly filled
                // edge appears in two live rows, counted once in the budget.
                added += new + 1 - old;
                if edges + added / 2 > MAX_EDGES {
                    return Err(TOO_LARGE.into());
                }
                if new != old {
                    degrees.remove(&(old, i));
                    degrees.insert((new, i));
                }
            }
            debug_assert_eq!(added % 2, 0);
            edges += added / 2;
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
    fn hub_and_packed_rows_keep_the_same_solution_under_reordered_input() {
        let n = Row::MAX_PACKED * 2 + 1;
        let mut edges = Vec::new();
        let mut diag = vec![0.125; n];
        for i in 1..n {
            let next = if i == n - 1 { 1 } else { i + 1 };
            for (j, w) in [(0, 0.1), (next, 0.7)] {
                edges.push((i.max(j), i.min(j), -w));
                diag[i] += w;
                diag[j] += w;
            }
        }
        let expected: Vec<_> = (0..n)
            .map(|k| {
                let t = k as f64 * 0.21;
                DVec3::new(t.sin(), t.cos(), 0.25)
            })
            .collect();
        let mut rhs: Vec<_> = expected.iter().zip(&diag).map(|(v, w)| *v * *w).collect();
        for &(i, j, w) in &edges {
            rhs[i] += expected[j] * w;
            rhs[j] += expected[i] * w;
        }
        let mut reverse = rhs.clone();
        Factor::new(&diag, &edges).unwrap().solve(&mut rhs);
        edges.reverse();
        Factor::new(&diag, &edges).unwrap().solve(&mut reverse);
        assert_eq!(rhs, reverse);
        assert!(
            rhs.iter()
                .zip(&expected)
                .all(|(a, b)| a.distance(*b) < 1e-11)
        );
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
