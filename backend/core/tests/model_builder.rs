use aier_core::model_builder::{ModelBuilder, Settings};
use dentcraft_mesh::TriMesh;
use glam::{DMat4, DQuat, DVec3};

fn grid() -> TriMesh {
    let mut m = TriMesh::new(vec![], vec![]);
    for j in 0..=32 {
        for i in 0..=40 {
            let x = (i as f64 - 20.) * 0.5;
            let y = (j as f64 - 16.) * 0.5;
            m.positions
                .push(DVec3::new(x, y, (x * 0.4).cos() * (y * 0.4).cos()));
            let b = j * 41 + i;
            if i > 0 && j > 0 {
                m.triangles
                    .extend([[b - 42, b - 41, b], [b - 42, b, b - 1]])
            }
        }
    }
    m
}
fn load(m: &TriMesh) -> Result<ModelBuilder, String> {
    ModelBuilder::load(&dentcraft_io::write_stl_binary(m), "stl")
}

// Full arch with either a deep untrimmed palatal sheet or a narrow slot
// beside a buccal wing. Both must retain the measured occlusal surface.
fn projected_arch(palate: bool) -> TriMesh {
    let mut m = TriMesh::new(vec![], vec![]);
    for row in 0..=96 {
        for col in 0..=128 {
            let x = (f64::from(col) - 64.) * 0.5;
            let y = (f64::from(row) - 48.) * 0.5;
            let d = (17. - x.abs()).min(y + 14.).clamp(0., 6.);
            m.positions
                .push(DVec3::new(x, y, if palate { -2. * d } else { 0. }));
            if col == 0
                || row == 0
                || (!palate
                    && (((31..=98).contains(&col) && row > 20)
                        || ((115..=120).contains(&col) && row > 50)))
            {
                continue;
            }
            let i = row * 129 + col;
            m.triangles
                .extend([[i - 130, i - 129, i], [i - 130, i, i - 1]]);
        }
    }
    m.remove_unreferenced_vertices();
    m
}

fn above_foot(m: &TriMesh, to_scan: DMat4, x: f64, y: f64) -> bool {
    let p = DVec3::new(x, y, 0.).truncate();
    m.triangles.iter().any(|t| {
        let tri = t.map(|i| m.positions[i as usize]);
        if !tri.iter().all(|q| q.z == 0.) {
            return false;
        }
        let v = tri.map(|q| to_scan.transform_point3(q).truncate() - p);
        let s = [0, 1, 2].map(|i| v[i].perp_dot(v[(i + 1) % 3]));
        s.iter().all(|&a| a <= 0.) || s.iter().all(|&a| a >= 0.)
    })
}

#[test]
fn rounded_arch_closes_a_narrow_wing_slot_but_preserves_the_central_opening() {
    for palate in [false, true] {
        let scan = projected_arch(palate);
        let mut builder = load(&scan).unwrap();
        let cfg = Settings {
            flush: true,
            trim: 0.,
            ..Settings::default()
        };
        let report: serde_json::Value =
            serde_json::from_str(&builder.build(&cfg).unwrap()).unwrap();
        assert_eq!(report["baseProfile"], "arch", "{report}");
        assert_eq!(report["bandDepth"].is_number(), palate, "{report}");
        let cols = serde_json::from_value(report["toScan"].clone()).unwrap();
        let to_scan = DMat4::from_cols_array(&cols);
        let result = builder.mesh().unwrap();
        let bytes = dentcraft_io::write_stl_binary(result);
        let mut round = dentcraft_io::read_stl(&bytes).unwrap();
        round.weld(0.);
        assert!(round.is_closed() && round.is_consistently_oriented());
        assert_eq!(round.connected_components().len(), 1);
        assert_eq!(round.non_manifold_edge_count(), 0);
        assert_eq!(round.bounds().unwrap().min.z, 0.);
        assert!(!above_foot(&round, to_scan, 0., 8.));
        assert!(above_foot(&round, to_scan, -22., 8.));
        assert!(above_foot(&round, to_scan, 26.5, 8.));
        assert!(above_foot(&round, to_scan, 0., -19.));
        // Walk the bed perimeter by the sidewall's bottom edges, independent
        // of the triangulation of the planar cap and the STL vertex order.
        let mut next = std::collections::HashMap::new();
        for &t in &round.triangles {
            let on_bed = t.map(|i| round.positions[i as usize].z == 0.);
            if on_bed.into_iter().filter(|&on| on).count() != 2 {
                continue;
            }
            let i = on_bed.iter().position(|&on| !on).unwrap();
            assert!(next.insert(t[(i + 1) % 3], t[(i + 2) % 3]).is_none());
        }
        assert!(next.len() > 100);
        for (&a, &b) in &next {
            let c = next[&b];
            let [p, q, r] = [a, b, c].map(|i| round.positions[i as usize]);
            let angle = (q - p).angle_between(r - q).to_degrees();
            assert!(angle < 15., "sharp corner at {q:?}, {angle} degrees");
        }
        let top = round
            .positions
            .iter()
            .map(|&p| to_scan.transform_point3(p))
            .collect::<Vec<_>>();
        for &p in scan.positions.iter().filter(|v| v.z == 0.).step_by(5) {
            assert!(top.iter().any(|q| q.distance(p) < 1e-5), "lost {p:?}");
        }
        // Explicit plate mode must still produce a continuous floor.
        let report: serde_json::Value = serde_json::from_str(
            &builder
                .build(&Settings {
                    plate: true,
                    flush: false,
                    ..cfg
                })
                .unwrap(),
        )
        .unwrap();
        assert_eq!(report["baseProfile"], "plate");
        let cols = serde_json::from_value(report["toScan"].clone()).unwrap();
        assert!(above_foot(
            builder.mesh().unwrap(),
            DMat4::from_cols_array(&cols),
            0.,
            8.
        ));
    }
}

#[test]
fn manual_palate_cut_keeps_the_exact_rim_when_the_shoulder_folds() {
    let scan = projected_arch(true);
    let mut builder = load(&scan).unwrap();
    for trim in [0., 0.4] {
        // The smoothed shoulder folds here. A direct wall must keep
        // the exact manual seam and never trigger automatic relief.
        let report: serde_json::Value = serde_json::from_str(
            &builder
                .build(&Settings {
                    automatic: false,
                    flush: true,
                    trim,
                    ..Settings::default()
                })
                .unwrap(),
        )
        .unwrap();
        assert!(report["bandDepth"].is_null());
        assert_eq!(report["sidewall"], "vertical");
        assert_eq!(report["adjustment"], 0.);
        let cols = serde_json::from_value(report["toScan"].clone()).unwrap();
        let to_scan = DMat4::from_cols_array(&cols);
        let source_loop = scan.boundary_loops().pop().unwrap();
        let seam = builder.boundary();
        if trim == 0. {
            assert_eq!(seam.len(), 3 * source_loop.len());
            for p in seam.as_chunks::<3>().0 {
                let q = to_scan.transform_point3(DVec3::new(p[0] as f64, p[1] as f64, p[2] as f64));
                assert!(
                    source_loop
                        .iter()
                        .any(|&id| scan.positions[id as usize].distance(q) < 1e-5)
                );
            }
        }
        assert!(above_foot(builder.mesh().unwrap(), to_scan, 0., 8.));
    }
}

// Broad occlusal plateau with a sloping fringe. The missing rectangle is
// larger than the normal hole-repair limit, regardless of vertex ordering.
fn arch_with_opening(at: u32) -> TriMesh {
    let mut m = TriMesh::new(vec![], vec![]);
    for j in 0..=64 {
        for i in 0..=80 {
            let x = (f64::from(i) - 40.) * 0.6;
            let y = (f64::from(j) - 32.) * 0.6;
            let z = -1.5 * (x.abs() - 16.).max(y.abs() - 11.).max(0.);
            m.positions.push(DVec3::new(x, y, z));
            if i == 0 || j == 0 || ((at..at + 2).contains(&i) && (28..36).contains(&j)) {
                continue;
            }
            let b = j * 81 + i;
            m.triangles
                .extend([[b - 82, b - 81, b], [b - 82, b, b - 1]]);
        }
    }
    m
}

#[test]
fn peripheral_opening_is_trimmed_without_filling_or_moving_the_plateau() {
    let input = arch_with_opening(78);
    let preflight: serde_json::Value = serde_json::from_str(&ModelBuilder::preflight(
        &dentcraft_io::write_stl_binary(&input),
        "stl",
    ))
    .unwrap();
    assert!(preflight["issue"].is_null());
    assert_eq!(preflight["peripheralOpening"], true);
    let mut builder = load(&input).unwrap();
    let info: serde_json::Value = serde_json::from_str(&builder.details()).unwrap();
    assert_eq!(info["peripheralOpening"], true);
    assert_eq!(info["patched"], 0);
    for flush in [true, false] {
        let report: serde_json::Value = serde_json::from_str(
            &builder
                .build(&Settings {
                    flush,
                    ..Default::default()
                })
                .unwrap(),
        )
        .unwrap();
        assert_eq!(report["bandDepth"], 8.5);
        assert!(report["retained"].as_f64().unwrap() > 0.55);
        let m = builder.mesh().unwrap();
        assert!(m.is_closed() && m.is_consistently_oriented());
        assert_eq!(m.non_manifold_edge_count(), 0);
        let transform: [f64; 16] = serde_json::from_value(report["toScan"].clone()).unwrap();
        let to_scan = DMat4::from_cols_array(&transform);
        let retained: Vec<_> = m
            .positions
            .iter()
            .map(|&v| to_scan.transform_point3(v))
            .collect();
        for &v in input.positions.iter().filter(|v| v.z == 0.) {
            assert!(retained.iter().any(|p| p.distance(v) < 1e-5));
        }
    }
    let err = builder
        .build(&Settings {
            automatic: false,
            ..Default::default()
        })
        .unwrap_err();
    assert!(err.contains("自动裁剪"));
    assert!(builder.mesh().is_none());
}

#[test]
fn disjoint_peripheral_defects_and_a_small_hole_are_checked_separately() {
    let mut m = arch_with_opening(78);
    m.triangles.retain(|t| {
        let b = *t.iter().max().unwrap();
        !((2..4).contains(&(b % 81)) && (28..36).contains(&(b / 81)))
    });
    m.triangles.remove(81 * 30);
    let mut builder = load(&m).unwrap();
    let info: serde_json::Value = serde_json::from_str(&builder.details()).unwrap();
    assert_eq!(info["peripheralCount"], 2);
    let report: serde_json::Value =
        serde_json::from_str(&builder.build(&Settings::default()).unwrap()).unwrap();
    assert!(report["patched"].as_u64().unwrap() > 0);
    assert!(builder.mesh().unwrap().is_closed());
    // A third defect on the occlusal plateau must not be hidden by the two
    // valid peripheral openings.
    m.triangles.retain(|t| {
        let b = *t.iter().max().unwrap();
        !((38..42).contains(&(b % 81)) && (18..26).contains(&(b / 81)))
    });
    assert!(load(&m).is_err());
}

#[test]
fn deeper_scan_retries_a_plane_that_preserves_more_surface() {
    let mut m = arch_with_opening(78);
    for p in &mut m.positions {
        p.z *= 2.;
    }
    let mut builder = load(&m).unwrap();
    let report: serde_json::Value =
        serde_json::from_str(&builder.build(&Settings::default()).unwrap()).unwrap();
    let depth = report["bandDepth"].as_f64().unwrap();
    assert!(depth > 8.5 && depth < 18.6, "{report}");
    assert!(report["retained"].as_f64().unwrap() >= 0.55);
    assert!(builder.mesh().unwrap().is_closed());
}

#[test]
fn opening_in_occlusal_surface_cannot_be_automatically_cut_or_capped() {
    let m = arch_with_opening(40);
    let error = load(&m).err().unwrap();
    let preflight: serde_json::Value = serde_json::from_str(&ModelBuilder::preflight(
        &dentcraft_io::write_stl_binary(&m),
        "stl",
    ))
    .unwrap();
    assert_eq!(preflight["issue"], error);
    assert!(error.contains("缺口"), "{error}");
}

#[test]
fn preflight_matches_both_separated_jaws_and_invalid_input() {
    for side in ["upper", "lower"] {
        let path = format!(
            "{}/../../fixtures/mouth-{side}.ply",
            env!("CARGO_MANIFEST_DIR")
        );
        let data = std::fs::read(path).unwrap();
        let report: serde_json::Value =
            serde_json::from_str(&ModelBuilder::preflight(&data, "ply")).unwrap();
        assert_eq!(report["bounds"].as_array().unwrap().len(), 6);
        let issue = report["issue"].as_str().unwrap();
        assert!(issue.contains("15 个独立区域"), "{side} {issue}");
        assert_eq!(ModelBuilder::load(&data, "ply").err().unwrap(), issue);
    }
    let report: serde_json::Value =
        serde_json::from_str(&ModelBuilder::preflight(b"broken", "ply")).unwrap();
    assert!(report["issue"].is_string() && report["bounds"].is_null());
}

#[test]
fn preflight_respects_edge_connectivity_and_existing_debris_limit() {
    let mut m = grid();
    // 2560 faces permit up to 12 isolated faces. Each added face touches the
    // main grid at just one vertex; vertex-based component tests miss these.
    for i in 0..13 {
        let p = m.positions[i];
        let start = m.positions.len() as u32;
        m.positions.extend([p - DVec3::Y, p - DVec3::Y + DVec3::Z]);
        m.triangles.push([i as u32, start, start + 1]);
        if i < 11 {
            continue;
        }
        let data = dentcraft_io::write_stl_binary(&m);
        let report: serde_json::Value =
            serde_json::from_str(&ModelBuilder::preflight(&data, "stl")).unwrap();
        if i == 11 {
            assert!(report["issue"].is_null());
            assert!(ModelBuilder::load(&data, "stl").is_ok());
        } else {
            let issue = report["issue"].as_str().unwrap();
            assert!(issue.contains("14 个独立区域"));
            assert_eq!(ModelBuilder::load(&data, "stl").err().unwrap(), issue);
        }
    }
}

#[test]
fn assembled_case_recovers_original_scan_pose_on_each_build() {
    let mut scan = grid();
    let rot = DQuat::from_rotation_x(0.35) * DQuat::from_rotation_z(0.41);
    for p in &mut scan.positions {
        *p = (rot * *p + DVec3::new(21., -35., 13.)).as_vec3().as_dvec3();
    }
    let mut builder = load(&scan).unwrap();
    for flip in [false, true] {
        let report = builder
            .build(&Settings {
                tilt: [4., -3., 29.],
                flip,
                height: if flip { 9. } else { 6. },
                flush: flip,
                ..Settings::default()
            })
            .unwrap();
        let report: serde_json::Value = serde_json::from_str(&report).unwrap();
        let cols = serde_json::from_value(report["toScan"].clone()).unwrap();
        let to_scan = DMat4::from_cols_array(&cols);
        assert!((to_scan.determinant() - 1.).abs() < 1e-10);
        let mesh = builder.mesh().unwrap();
        let recovered: Vec<_> = mesh
            .positions
            .iter()
            .map(|&p| to_scan.transform_point3(p))
            .collect();
        // Verify retained anatomy against the original binary32 scan, not
        // against the re-centred preview or the generated skirt.
        for j in 8..24 {
            for i in 8..32 {
                let expected = scan.positions[j * 41 + i];
                assert!(recovered.iter().any(|q| q.distance(expected) < 1e-5));
            }
        }
    }
}

#[test]
fn flush_model_is_watertight_without_a_projecting_flange() {
    let mut builder = load(&grid()).unwrap();
    let mut cfg: Settings = serde_json::from_str("{}").unwrap();
    assert!(!cfg.flush);
    builder.build(&cfg).unwrap();
    let standard = builder.mesh().unwrap().clone();
    let boundary = builder.boundary();
    cfg.flush = true;
    builder.build(&cfg).unwrap();
    let flush = builder.mesh().unwrap();
    assert_eq!(builder.boundary(), boundary);
    assert_eq!(
        flush.bounds().unwrap().max.z,
        standard.bounds().unwrap().max.z
    );
    assert_eq!(flush.bounds().unwrap().min.z, 0.);
    assert!(flush.bounds().unwrap().size().x < standard.bounds().unwrap().size().x);
    assert!(flush.signed_volume() < standard.signed_volume());
    assert!(flush.is_closed() && flush.is_consistently_oriented());
    assert_eq!(flush.non_manifold_edge_count(), 0);
    // Every floor vertex lies directly below a retained wall vertex.
    for p in flush.positions.iter().filter(|p| p.z == 0.) {
        assert!(
            flush
                .positions
                .iter()
                .any(|q| q.z > 0. && q.truncate() == p.truncate())
        );
    }
}

#[test]
fn height_profile_and_precision() {
    let mut b = load(&grid()).unwrap();
    let mut s = Settings {
        automatic: false,
        ..Settings::default()
    };
    let raw = b.positions();
    b.build(&s).unwrap();
    let first = b.mesh().unwrap().clone();
    assert!(first.is_closed() && first.is_consistently_oriented());
    assert_eq!(first.bounds().unwrap().min.z, 0.);
    let seam = b.boundary();
    s.height += 3.;
    b.build(&s).unwrap();
    let second = b.mesh().unwrap();
    assert!((second.bounds().unwrap().max.z - first.bounds().unwrap().max.z - 3.).abs() < 1e-5);
    assert!(second.signed_volume() > first.signed_volume());
    s.height -= 3.;
    s.profile[1] = 0.5;
    s.plate = true;
    b.build(&s).unwrap();
    assert_ne!(b.boundary(), seam);
    // Retained points on the interior must coincide after a single rigid Z shift.
    let top = raw
        .chunks_exact(3)
        .filter(|p| p[0].abs() < 5. && p[1].abs() < 5.)
        .map(|p| p[2])
        .fold(f32::NEG_INFINITY, f32::max) as f64;
    let mesh = b.mesh().unwrap();
    let dz = mesh
        .positions
        .iter()
        .filter(|p| p.x.abs() < 5. && p.y.abs() < 5.)
        .map(|p| p.z)
        .fold(f64::NEG_INFINITY, f64::max)
        - top;
    let mut retained = 0;
    for p in raw.chunks_exact(3) {
        if p[0].abs() < 5. && p[1].abs() < 5. {
            let shifted = DVec3::new(p[0] as f64, p[1] as f64, p[2] as f64 + dz);
            assert!(mesh.positions.iter().any(|q| q.distance(shifted) < 1e-5));
            retained += 1;
        }
    }
    assert!(retained > 200);
    assert_eq!(mesh.non_manifold_edge_count(), 0);
    let stl = dentcraft_io::write_stl_binary(mesh);
    let mut round = dentcraft_io::read_stl(&stl).unwrap();
    round.weld(0.);
    assert!(round.is_closed() && round.is_consistently_oriented());
    assert_eq!(round.connected_components().len(), 1);
    assert!(b.build(&Settings { thickness: 9., ..s }).is_err());
    assert!(b.mesh().is_none());
}

#[test]
fn repairs_only_bounded_holes_and_rejects_bad_edges() {
    let mut m = grid();
    m.triangles.remove(543);
    m.triangles[30].swap(1, 2);
    m.triangles.push(m.triangles[0]);
    m.triangles.push([2, 2, 2]);
    let mut b = load(&m).unwrap();
    let meta: serde_json::Value = serde_json::from_str(&b.details()).unwrap();
    assert!(meta["patched"].as_u64().unwrap() > 0);
    b.build(&Settings::default()).unwrap();
    let mut m = grid();
    let [a, b, _] = m.triangles[100];
    m.triangles.push([a, b, 0]);
    assert!(load(&m).is_err());
    assert!(ModelBuilder::load(b"broken", "ply").is_err());
}

#[test]
fn closed_scan_uses_a_plane_instead_of_open_arch_distances() {
    let mut b = load(&grid()).unwrap();
    b.build(&Settings::default()).unwrap();
    let mut closed = load(b.mesh().unwrap()).unwrap();
    assert!(closed.handles().is_empty());
    assert!(
        closed
            .build(&Settings {
                trim: 0.,
                ..Settings::default()
            })
            .is_err()
    );
    closed
        .build(&Settings {
            trim: 1.,
            ..Settings::default()
        })
        .unwrap();
    assert!(closed.mesh().unwrap().is_closed());
}
