//! Engineering regressions only. No patient geometry is embedded here.
use dentcraft_design::{
    DesignError, InnerSurfaceParams, StumpParams, best_insertion_axis_with_margin,
    inner::seating_check, inner_surface, margin_overhang, prepared_stump, undercut_map,
};
use dentcraft_mesh::TriMesh;
use glam::{DQuat, DVec3};

// A patch with a single protruding tip in an upper-jaw (-Z) frame.
// Its perpendicular excess and azimuth reproduce the reported numbers exactly.
#[test]
fn upper_26_overhang_and_rigid_transforms() {
    let theta = 114.2_f64.to_radians();
    let rotation = DQuat::from_rotation_x(std::f64::consts::PI) * DQuat::from_rotation_z(theta);
    let at = |x, y, z| rotation * DVec3::new(x, y, z) + DVec3::new(13., -7., 8.);
    let edge = [
        at(-3., -3., 0.),
        at(3., -3., 0.),
        at(3., 3., 0.),
        at(-3., 3., 0.),
    ];
    let mut mesh = TriMesh {
        positions: vec![at(0., -1., 1.), at(3.533501, 0., 1.5), at(0., 1., 1.)],
        triangles: vec![[0, 1, 2]],
    };
    let params = InnerSurfaceParams::default();
    let mut points = vec![];
    let m = seating_check(&mesh, &[0], &edge, -DVec3::Z, &params, |p| points.push(p)).unwrap();
    assert_eq!(points, vec![m]);
    assert!(m.point.distance(mesh.positions[1]) < 1e-10);
    assert!(m.margin_point.distance(at(3., 0., 0.)) < 1e-10);
    assert!((m.height_above_margin - 1.5).abs() < 1e-10);
    let err = inner_surface(&mesh, &[0], &edge, -DVec3::Z, &params).unwrap_err();
    assert_eq!(
        err.to_string(),
        "margin undercut: worst horizontal overhang 0.533501 mm at azimuth 114.2 degrees"
    );
    assert_eq!(
        err,
        DesignError::MarginUndercut {
            depth: m.depth,
            sector_deg: m.sector_deg
        }
    );
    let q = DQuat::from_rotation_y(0.94);
    let transform = |p| q * p + DVec3::new(-3., 12., 6.);
    mesh.positions.iter_mut().for_each(|p| *p = transform(*p));
    let rotated = margin_overhang(&mesh, &[0], &edge.map(transform), q * (-DVec3::Z)).unwrap();
    assert!((m.depth - rotated.depth).abs() < 1e-9);
    assert!(rotated.point.distance(transform(m.point)) < 1e-9);
    assert!(rotated.margin_point.distance(transform(m.margin_point)) < 1e-9);
}

#[test]
fn optimised_stump_seats_without_moving_the_margin() {
    let die = prepared_stump(&StumpParams {
        tilt_deg: 14.,
        segments: 96,
        wall_steps: 3,
        ..Default::default()
    })
    .unwrap();
    let (mesh, faces, edge) = (&die.mesh, &die.region, &die.margin);
    let params = InnerSurfaceParams {
        grid_step: 0.08,
        ..Default::default()
    };
    let first = margin_overhang(mesh, faces, edge, DVec3::Z).unwrap();
    assert!(first.depth > params.min_undercut_depth);
    let best = best_insertion_axis_with_margin(mesh, faces, edge, Some(DVec3::Z), 15.).unwrap();
    let check = seating_check(mesh, faces, edge, best.axis, &params, |_| {
        panic!("unexpected obstruction")
    })
    .unwrap();
    assert_eq!(Some(check), best.margin_overhang);
    assert!(best.tilt_deg <= 15.00001);
    let map = undercut_map(mesh, faces, best.axis).unwrap();
    assert!(map.undercut_area < undercut_map(mesh, faces, DVec3::Z).unwrap().undercut_area);
    let inner = inner_surface(mesh, faces, edge, best.axis, &params).unwrap();
    for (&id, &p) in inner.boundary.iter().zip(edge) {
        assert_eq!(inner.mesh.positions[id as usize], p);
    }
    assert!(matches!(
        seating_check(mesh, faces, edge, -best.axis, &params, |_| {}),
        Err(DesignError::PrepFacesAway { .. })
    ));
    let mut crossed = edge.clone();
    crossed.swap(0, 5);
    assert!(matches!(
        seating_check(mesh, faces, &crossed, best.axis, &params, |_| {}),
        Err(DesignError::InvalidMargin)
    ));
}

#[test]
fn seating_boundary_and_scan_noise_are_distinct() {
    let params = InnerSurfaceParams::default();
    assert_eq!(params.min_undercut_depth, 0.05);
    let margin = [
        DVec3::ZERO,
        DVec3::X * 3.,
        DVec3::new(3., 3., 0.),
        DVec3::Y * 3.,
    ];
    for (depth, height, blocked) in [
        (0.05, 1., false),
        (0.0501, 1., true),
        (0.6, 0.199, false),
        (0.6, 0.201, true),
    ] {
        let mesh = TriMesh {
            positions: vec![
                DVec3::new(1., 1., height),
                DVec3::new(3. + depth, 1.5, height),
                DVec3::new(1., 2., height),
            ],
            triangles: vec![[0, 1, 2]],
        };
        let mut count = 0;
        seating_check(&mesh, &[0], &margin, DVec3::Z, &params, |_| count += 1).unwrap();
        assert_eq!(count > 0, blocked);
        let result = inner_surface(&mesh, &[0], &margin, DVec3::Z, &params);
        assert_eq!(
            matches!(result, Err(DesignError::MarginUndercut { .. })),
            blocked
        );
    }
}
