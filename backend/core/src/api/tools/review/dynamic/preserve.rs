//! Project a local cotangent ARAP solution onto the permitted relief axis.
//! Direct contact targets and the stationary crown form Dirichlet constraints.
use super::{DVec3, MAX_STEP, MAX_TOTAL};
use crate::api::brush::arap::Arap;

pub(super) fn blend_transition(
    xyz: &[DVec3],
    faces: &[[u32; 3]],
    axis: DVec3,
    demand: &[f64],
    previous: &[f64],
    height: &mut [f64],
) {
    let offset = xyz.len() - demand.len();
    let free = |i: usize| {
        i >= offset && demand[i - offset] >= 0. && height[i] > previous[i] + demand[i - offset]
    };
    if !(offset..xyz.len()).any(free) {
        return;
    }
    // Include only transition faces and their fixed one-ring. Independent
    // patches yield disjoint blocks in the existing sparse LDL solver.
    let mut local = vec![usize::MAX; xyz.len()];
    let mut ids = Vec::new();
    let mut patch = Vec::new();
    for tri in faces {
        if !tri.iter().any(|&v| free(v as usize)) {
            continue;
        }
        patch.push(tri.map(|v| {
            let i = v as usize;
            if local[i] == usize::MAX {
                local[i] = ids.len();
                ids.push(i);
            }
            local[i]
        }));
    }
    let rest: Vec<_> = ids.iter().map(|&i| xyz[i]).collect();
    let targets: Vec<_> = ids
        .iter()
        .map(|&i| xyz[i] + axis * (height[i] - previous[i]))
        .collect();
    let mobility: Vec<_> = ids
        .iter()
        .map(|&i| if height[i] > previous[i] { 1. } else { 0. })
        .collect();
    let handles: Vec<_> = ids.iter().map(|&i| !free(i)).collect();
    // The original geodesic envelope remains valid when a degenerate or
    // very large patch exceeds the sparse solver's work budget.
    let Ok(solved) =
        Arap::new(rest, &patch, &mobility, &handles).and_then(|solver| solver.solve(&targets, 4))
    else {
        return;
    };
    let mut cap: Vec<_> = ids.iter().map(|&i| height[i] - previous[i]).collect();
    for tri in patch {
        let peak = tri
            .iter()
            .map(|&v| height[ids[v]] - previous[ids[v]])
            .fold(0., f64::max);
        for v in tri {
            cap[v] = cap[v].max(peak);
        }
    }
    for (v, i) in ids.into_iter().enumerate() {
        if handles[v] {
            continue;
        }
        // Don't erase measured relief or invent a new local maximum.
        // Attenuate to zero at the existing geodesic footprint boundary.
        let projected = (solved[v] - xyz[i]).dot(axis);
        let step = height[i] - previous[i];
        if projected.is_finite() && projected > step {
            height[i] =
                (previous[i] + projected.min(cap[v]).min(2. * step).min(MAX_STEP)).min(MAX_TOTAL);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arap_carries_a_ridge_into_the_transition_without_moving_constraints() {
        // A narrow ridge connects the relief handle to the free centre. Two
        // flanks plus the opposite ridge end are fixed (mask / unobserved).
        let p = [
            DVec3::new(0., 0., 0.04),
            DVec3::new(-0.4, 0., 0.04),
            DVec3::new(0., -0.4, 0.),
            DVec3::new(0.4, 0., 0.04),
            DVec3::new(0., 0.4, 0.),
        ];
        let f = [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1]];
        for axis in [DVec3::Z, -DVec3::Z] {
            let mut h = [0.01, 0.21, 0., 0., 0.];
            let demand = [0., 0.21, -1., 0., -1.];
            blend_transition(&p, &f, axis, &demand, &[0.; 5], &mut h);
            assert_eq!(h[1..], [0.21, 0., 0., 0.]);
            assert!(h[0] > 0.01 && h[0] <= 0.02, "{h:?}");
            assert!((h[1] - 2. * h[0] + h[3]).abs() < 0.19);
        }
    }
}
