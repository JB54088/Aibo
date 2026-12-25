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
