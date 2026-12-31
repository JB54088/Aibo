//! Feature-aware, normal-only crown smoothing. Distances are in millimetres.
//! Keep the filter stencil independent of brush falloff and tessellation.
use super::{DVec3, Surface, TriMesh, fitted_plane, smooth};

const SIGMA_MM: f64 = 0.105;
const HEIGHT_MM: f64 = 0.025;
const NORMAL_SIGMA: f64 = 0.20;
const NEIGHBOR_LIMIT: usize = 96;

impl Surface {
    /// Return Jacobi targets in active order. The caller applies each brush
    /// weight once, then checks wall thickness, inversions and intersections.
    pub(super) fn adaptive_smooth(
        &mut self,
        mesh: &TriMesh,
        active: &[(u32, f64)],
        center: DVec3,
        axis: DVec3,
    ) -> Vec<DVec3> {
        if active.is_empty() {
            return vec![];
        }
        let (origin, plane) = fitted_plane(mesh, active, center, axis);
        let mut frames = Vec::with_capacity(active.len());
        let mut mass = 0.;
        let mut residual = 0.;
        let mut high = 0.0_f64;
        let mut alignment = 1.0_f64;
        for &(i, weight) in active {
            let (normal, area) = self.frame(mesh, i);
            frames.push((normal, area));
            let gap = (origin - mesh.positions[i as usize]).dot(plane);
            mass += area * weight;
            residual += area * weight * gap * gap;
            high = high.max(gap.abs());
            alignment = alignment.min(normal.dot(plane));
        }
        // A small RMS alone misses thin crests and a few high outliers.
        // Gate the whole-footprint plane by both peak residual and the worst
        // normal. Smooth transitions avoid hard switches along a stroke.
        let rms = (residual / mass.max(1e-14)).sqrt();
        let flat = if active.len() >= 6 {
            smooth((HEIGHT_MM - rms) / (0.6 * HEIGHT_MM))
                * smooth((3. * HEIGHT_MM - high) / (1.4 * HEIGHT_MM))
                * smooth((alignment - 0.925) / 0.055)
        } else {
            0.
        };
        // A coherent flat patch can use the two cached Taubin passes
        // directly. Compute the curvature tensor only near features.
        let mut shifts = if flat < 1. {
            self.bilateral_shifts(mesh, active, &mut frames)
        } else {
            vec![0.; active.len()]
        };
        if flat > 0. {
            let filtered = self.taubin(mesh, active);
            for (i, &(v, _)) in active.iter().enumerate() {
                let p = mesh.positions[v as usize];
                let n = frames[i].0;
                let plane_shift = (origin - p).dot(plane) * plane.dot(n);
                let taubin_shift = (filtered[i] - p).dot(n);
                let denoised = (0.45 * plane_shift + 0.55 * taubin_shift).clamp(-0.035, 0.035);
                shifts[i] += flat * (denoised - shifts[i]);
            }
        }
        // Limit the first variation of volume *after* combining the three
        // predictions. Neither locks nor already stationary ridges receive
        // displacement to make up for the motion of other vertices.
        let flux: f64 = active
            .iter()
            .enumerate()
            .map(|(i, &(_, weight))| frames[i].1 * weight * shifts[i])
            .sum();
        let drift = if mass > 1e-14 { flux / mass } else { 0. };
        active
            .iter()
            .enumerate()
            .map(|(i, &(v, _))| {
                let shift = shifts[i];
                let cap = 0.35 * shift.abs();
                mesh.positions[v as usize] + frames[i].0 * (shift - drift.clamp(-cap, cap))
            })
            .collect()
    }

    fn frame(&self, mesh: &TriMesh, i: u32) -> (DVec3, f64) {
        let g = self
            .adjacency
            .faces(i)
            .iter()
            .map(|&f| mesh.triangle_cross(f as usize))
            .sum::<DVec3>()
            / 6.;
        (g.normalize_or_zero(), g.length())
    }

    fn bilateral_shifts(
        &mut self,
        mesh: &TriMesh,
        active: &[(u32, f64)],
        frames: &mut Vec<(DVec3, f64)>,
    ) -> Vec<f64> {
        // DentCraft fits a curvature tensor using differences of neighbouring
        // normals. Include the complete fan of every one-ring neighbour so
        // that artificial patch boundaries cannot bias those normals.
        let mut halo: Vec<_> = active.iter().map(|&(i, _)| i).collect();
        for &(i, _) in active {
            halo.extend_from_slice(self.adjacency.neighbors(i));
        }
        halo.sort_unstable();
        halo.dedup();
        let faces = self.incident(halo);
        let mut patch = TriMesh::default();
        // Use the existing vertex slots as a dense global-to-patch map for
        // this evaluation, then release them before the line-search stage.
        let mut source = Vec::with_capacity(active.len());
        for &(i, _) in active {
            self.move_index[i as usize] = source.len() as u32;
            source.push(i);
        }
        for f in faces {
            let triangle = mesh.triangles[f as usize].map(|i| {
                let slot = &mut self.move_index[i as usize];
                if *slot == u32::MAX {
                    *slot = source.len() as u32;
                    source.push(i);
                }
                *slot
            });
            patch.triangles.push(triangle);
        }
        patch.positions = source.iter().map(|&v| mesh.positions[v as usize]).collect();
        let curvature = patch.principal_curvatures();
        // Keep complete vertex fans even on the patch boundary.
        frames.extend(source[active.len()..].iter().map(|&v| self.frame(mesh, v)));

        let mut visited = vec![usize::MAX; source.len()];
        let mut queue = Vec::with_capacity(NEIGHBOR_LIMIT);
        let mut shifts = Vec::with_capacity(active.len());
        for (i, &(v, _)) in active.iter().enumerate() {
            let p = patch.positions[i];
            let n = frames[i].0;
            let k = curvature[i];
            let shortest = self
                .adjacency
                .neighbors(v)
                .iter()
                .map(|&j| p.distance(mesh.positions[j as usize]))
                .fold(f64::INFINITY, f64::min);
            if n == DVec3::ZERO || !shortest.is_finite() || shortest < 1e-10 {
                shifts.push(0.);
                continue;
            }
            // Sparse scans need enough support for their first ring. Dense
            // scans integrate by area over a fixed physical footprint.
            let sigma = SIGMA_MM.max(0.75 * shortest);
            let max_d2 = (2.4 * sigma).powi(2);
            queue.clear();
            queue.push(i);
            visited[i] = i;
            let mut cursor = 0;
            let mut ring_end = 1;
            let mut sum = 0.;
            let mut total = 0.;
            let mut completed = (sum, total);
            // Flood only connected, similarly oriented neighbours. No sample
            // across a thin wall, even if it is spatially within the kernel.
            'flood: while cursor < queue.len() {
                if cursor == ring_end {
                    completed = (sum, total);
                    ring_end = queue.len();
                }
                let center = queue[cursor];
                cursor += 1;
                // A fixed vertex provides boundary data but is never a
                // stepping stone to another editable area across a lock.
                if self.mask[source[center] as usize] == 0. {
                    continue;
                }
                for &other in self.adjacency.neighbors(source[center]) {
                    let j = self.move_index[other as usize] as usize;
                    if j >= source.len() || visited[j] == i || (other as usize) < self.offset {
                        continue;
                    }
                    visited[j] = i;
                    let d = patch.positions[j] - p;
                    let d2 = d.length_squared();
                    let cosine = frames[j].0.dot(n).clamp(-1., 1.);
                    if d2 > max_d2 || cosine < 0.5 {
                        continue;
                    }
                    // Dropping only the tail of a ring favours whichever
                    // direction happens to have lower vertex indices.
                    if queue.len() == NEIGHBOR_LIMIT {
                        (sum, total) = completed;
                        break 'flood;
                    }
                    // Offset from a circular arc in the centre normal
                    // direction. Blend with a local quadratic predictor to
                    // reduce the influence of noisy individual normals.
                    let arc = d.dot(n + frames[j].0) / (1. + cosine);
                    let u = d.dot(k.dir1);
                    let v = d.dot(k.dir2);
                    let quad = d.dot(n) + 0.5 * (u * u * k.k1 + v * v * k.k2);
                    let height = 0.75 * arc + 0.25 * quad;
                    // Predicted squared normal rotation by principal axis.
                    // On a crest, favour smoothing along it, not across it.
                    let bend = (u * k.k1).powi(2) + (v * k.k2).powi(2);
                    let spatial = d2 / (sigma * sigma);
                    let range = (height / HEIGHT_MM).powi(2);
                    let angular = (2. * (1. - cosine) + bend) / NORMAL_SIGMA.powi(2);
                    let w = frames[j].1 * (-0.5 * (spatial + range + angular)).exp();
                    total += w;
                    sum += w * height;
                    queue.push(j);
                }
            }
            // Centre sample damps ill-conditioned fits on sharp tips.
            let shift = (0.72 * sum / (total + 0.4 * frames[i].1)).clamp(-0.035, 0.035);
            shifts.push(shift);
        }
        for i in source {
            self.move_index[i as usize] = u32::MAX;
        }
        shifts
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn relief(p: DVec3) -> f64 {
        0.25 * (-((p.x / 1.6).powi(2) + (p.y / 0.25).powi(2))).exp()
    }

    fn specimen(density: i32, sign: f64, noise: f64) -> TriMesh {
        let half = density * 2;
        let row = (2 * half + 1) as u32;
        let mut mesh = TriMesh::default();
        let mut seed = 17u32;
        for y in -half..=half {
            for x in -half..=half {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                let mut p = DVec3::new(x as f64, y as f64, 0.) / density as f64;
                p.z = sign * relief(p) + noise * (seed as f64 / 2147483648. - 1.);
                let a = mesh.vertex_count() as u32;
                mesh.positions.push(p);
                if y < half && x < half {
                    let (b, c, d) = (a + 1, a + row + 1, a + row);
                    mesh.triangles.extend(if (x + y) % 2 == 0 {
                        [[a, b, c], [a, c, d]]
                    } else {
                        [[a, b, d], [b, c, d]]
                    });
                }
            }
        }
        mesh
    }

    fn smooth_repeatedly(mesh: &mut TriMesh) {
        let mut surface = Surface::new(mesh, 0, &[], &[]);
        let active: Vec<_> = mesh
            .positions
            .iter()
            .enumerate()
            .filter_map(|(i, p)| {
                let r = p.x.hypot(p.y) / 1.6;
                (r < 1.).then_some((i as u32, 0.6 * super::super::falloff(r)))
            })
            .collect();
        for _ in 0..10 {
            let targets = surface.adaptive_smooth(mesh, &active, DVec3::ZERO, DVec3::Z);
            assert_eq!(targets.len(), active.len());
            for (&(i, w), q) in active.iter().zip(targets) {
                let p = &mut mesh.positions[i as usize];
                assert!(q.is_finite());
                *p = p.lerp(q, w);
            }
        }
    }

    #[test]
    fn preserves_crest_and_groove_across_densities() {
        for sign in [1., -1.] {
            for density in [8, 16] {
                let mut mesh = specimen(density, sign, 0.);
                let center = mesh.vertex_count() / 2;
                let before = mesh.positions[center].z;
                smooth_repeatedly(&mut mesh);
                let loss = (mesh.positions[center].z - before).abs();
                eprintln!("density {density}, sign {sign}, central drift {loss:.8} mm");
                assert!(loss < 0.001);
            }
        }
    }

    #[test]
    fn denoises_flats_and_crest_without_erasing_the_ridge() {
        for density in [8, 16] {
            let mut mesh = specimen(density, 1., 0.012);
            let initial = mesh.clone();
            let rms = |m: &TriMesh, crest: bool| {
                let mut total = 0.;
                let mut count = 0;
                for (i, &p) in m.positions.iter().enumerate() {
                    let orig = initial.positions[i];
                    if orig.x.hypot(orig.y) <= 1.1
                        && if crest {
                            orig.y == 0.
                        } else {
                            orig.y.abs() >= 0.625
                        }
                    {
                        total += (p.z - relief(p)).powi(2);
                        count += 1;
                    }
                }
                (total / count as f64).sqrt()
            };
            smooth_repeatedly(&mut mesh);
            for crest in [false, true] {
                let (before, after) = (rms(&initial, crest), rms(&mesh, crest));
                eprintln!("density {density}, crest {crest}, RMS {before:.8} -> {after:.8} mm");
                assert!(after < before * 0.85);
            }
        }
    }

    #[test]
    fn keeps_planar_region_stationary_and_halo_read_only() {
        let mut mesh = specimen(8, 0., 0.);
        let shift = DVec3::new(-56., 94., 26.);
        for p in &mut mesh.positions {
            p.z = 0.5 * p.x + 0.2 * p.y;
            *p += shift;
        }
        let id = (mesh.vertex_count() / 2) as u32;
        let mut surface = Surface::new(&mesh, 0, &[], &[]);
        let targets = surface.adaptive_smooth(&mesh, &[(id, 1.)], shift, DVec3::Z);
        assert_eq!(targets.len(), 1);
        assert!(targets[0].distance(shift) < 1e-10);
        assert!(
            surface
                .adaptive_smooth(&mesh, &[], shift, DVec3::Z)
                .is_empty()
        );
    }

    #[test]
    fn shallow_planar_noise_benefits_from_the_plane_and_taubin_path() {
        for density in [8, 16] {
            let mut mesh = specimen(density, 0., 0.009);
            let offset = DVec3::new(90., -31., 80.);
            let n = DVec3::new(-0.31, 0.2, 1.).normalize();
            for p in &mut mesh.positions {
                p.z += 0.31 * p.x - 0.2 * p.y;
                *p += offset;
            }
            let mut surface = Surface::new(&mesh, 0, &[], &[]);
            let active: Vec<_> = mesh
                .positions
                .iter()
                .enumerate()
                .filter_map(|(i, &p)| ((p - offset).length() < 1.2).then_some((i as u32, 1.)))
                .collect();
            let rms = |positions: &[DVec3]| {
                (positions
                    .iter()
                    .map(|p| (*p - offset).dot(n).powi(2))
                    .sum::<f64>()
                    / positions.len() as f64)
                    .sqrt()
            };
            let taubin = surface.taubin(&mesh, &active);
            let adaptive = surface.adaptive_smooth(&mesh, &active, offset, n);
            eprintln!(
                "planar, density {density}, raw Taubin {:.8} / adaptive {:.8} mm",
                rms(&taubin),
                rms(&adaptive)
            );
            assert!(rms(&adaptive) < 0.8 * rms(&taubin));
            assert!(surface.move_index.iter().all(|&slot| slot == u32::MAX));
            for (&(i, _), q) in active.iter().zip(adaptive) {
                let d = q - mesh.positions[i as usize];
                assert!(d.cross(surface.normal(&mesh, i)).length() < 1e-10);
            }
        }
    }

    #[test]
    fn smoothing_commands_are_identical_across_flat_and_curved_patches() {
        use super::super::{Profile, Stamp};
        for relief in [0., 0.12, 1., -1.] {
            let mesh = specimen(8, relief, 0.007);
            let mut surface = Surface::new(&mesh, 0, &[], &[]);
            let stamp = |mode| Stamp {
                profile: Profile::default(),
                mode,
                hit: mesh.positions[mesh.vertex_count() / 2],
                delta: DVec3::ZERO,
                radius: 1.6,
                strength: 0.6,
            };
            let moves = surface.proposals(&mesh, stamp(4));
            assert!(!moves.is_empty());
            assert_eq!(moves, surface.proposals(&mesh, stamp(5)));
            assert!(surface.move_index.iter().all(|&slot| slot == u32::MAX));
        }
    }

    #[test]
    fn checked_brush_moves_no_locked_vertices_and_limits_volume_drift() {
        use super::super::{Profile, Stamp};
        let mut mesh = TriMesh::uv_sphere(2., 96, 48);
        for (i, p) in mesh.positions.iter_mut().enumerate() {
            *p += p.normalize() * (0.008 * (i as f64 * 8.29).sin());
        }
        let before = mesh.clone();
        let mut surface = Surface::new(&mesh, 0, &[], &[]);
        for (i, p) in mesh.positions.iter().enumerate() {
            if p.y > 0.3 {
                surface.mask[i] = 0.;
            }
        }
        for _ in 0..10 {
            let stamp = Stamp {
                profile: Profile::default(),
                mode: 5,
                hit: DVec3::X * 2.,
                delta: DVec3::ZERO,
                radius: 1.6,
                strength: 0.6,
            };
            let moves = surface.proposals(&mesh, stamp);
            assert!(!moves.is_empty());
            assert!(moves.iter().all(|&(i, _, _)| surface.mask[i as usize] > 0.));
            surface.apply_checked(&mut mesh, &moves).unwrap();
        }
        assert_eq!(before.triangles, mesh.triangles);
        let drift = (before.signed_volume() - mesh.signed_volume()).abs();
        eprintln!("checked closed mesh, absolute volume drift {drift:.8} mm^3");
        assert!(drift < 0.001);
        for (i, p) in mesh.positions.iter().enumerate() {
            if surface.mask[i] == 0. || before.positions[i].x < 0. {
                assert_eq!(*p, before.positions[i]);
            }
        }
    }
}
