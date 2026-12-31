//! Opt-in release diagnostics. Never use wall-clock time as a CI assertion.
use super::*;
use std::hint::black_box;
use std::time::Instant;

fn measure<T>(name: &str, mut work: impl FnMut() -> T) {
    for _ in 0..5 {
        black_box(work());
    }
    let mut samples = [0.; 50];
    for t in &mut samples {
        let start = Instant::now();
        black_box(work());
        *t = start.elapsed().as_secs_f64() * 1e6;
    }
    samples.sort_by(f64::total_cmp);
    println!(
        "{name}: {:.3} / {:.3} us",
        samples.iter().sum::<f64>() / 50.,
        samples[47]
    );
}

#[test]
#[ignore = "npm run bench:sculpt:core"]
fn sculpt_timings() {
    for (cols, bands) in [(250, 200), (400, 250), (500, 500)] {
        let mut mesh = TriMesh::uv_sphere(5., cols, bands + 1);
        for p in &mut mesh.positions {
            p.y *= 0.9;
            p.z = 0.8 * p.z + 0.23 * (p.x * 1.6).cos() * (p.y * 1.3).sin();
        }
        let mut surface = Surface::new(&mesh, 0, &[], &[]);
        let center = DVec3::X * 5.;
        let radius = 0.85;
        let hit = surface.bvh.closest_point(&mesh, center).unwrap();
        let seeds = mesh.triangles[hit.triangle as usize]
            .map(|i| (i as usize, mesh.positions[i as usize].distance(hit.point)));
        let axis = mesh.triangle_cross(hit.triangle as usize).normalize();
        println!("{} faces; native mean / p95", mesh.triangle_count());
        measure("closest", || {
            surface.bvh.closest_point(&mesh, black_box(center))
        });
        measure("walk", || {
            surface
                .walk
                .run(&mesh, &surface.adjacency, seeds, radius, |_| true);
            surface.walk.reached.len()
        });
        let vertices = &surface.walk.reached;
        let d = &surface.walk.distance;
        println!("{} vertices", vertices.len());
        measure("facing", || {
            vertices
                .iter()
                .map(|&i| {
                    let normal = glam::Vec3::from_slice(&surface.normals[3 * i..]).as_dvec3();
                    smooth(2. * normal.dot(axis))
                })
                .sum::<f64>()
        });
        for smoothstep in [false, true] {
            let profile = Profile {
                smoothstep,
                ..Profile::default()
            };
            measure(if smoothstep { "smoothstep" } else { "gaussian" }, || {
                vertices
                    .iter()
                    .map(|&i| profile.weight(d[i] / radius))
                    .sum::<f64>()
            });
        }
        let active: Vec<_> = vertices
            .iter()
            .map(|&i| (i as u32, Profile::default().weight(d[i] / radius)))
            .collect();
        let faces = surface.incident(active.iter().map(|v| v.0));
        measure("taubin", || surface.taubin(&mesh, &active));
        measure("plane", || fitted_plane(&mesh, &active, center, axis));
        measure("adaptive smoothing", || {
            surface.adaptive_smooth(&mesh, &active, center, axis)
        });
        measure("refit", || surface.bvh.refit(&mesh, faces.iter().copied()));
        measure("normals+xyz", || surface.update_buffers(&mesh, &faces));
        let forward: Vec<_> = active
            .iter()
            .map(|&(i, w)| {
                let p = mesh.positions[i as usize];
                (i, p, p + axis * (0.01 * w))
            })
            .collect();
        let back: Vec<_> = forward.iter().map(|&(i, p, q)| (i, q, p)).collect();
        let mut reverse = false;
        measure("checked apply", || {
            surface
                .apply_checked(&mut mesh, if reverse { &back } else { &forward })
                .unwrap();
            reverse = !reverse;
        });
    }
}
