use aier_core::{demo_jaw, make_margin_tracer, open_mesh};

// Use the very same generated PLY files (including their f32 quantisation) as the web app.
#[test]
fn selected_tooth_contacts() {
    let codes = std::env::var("AIER_TEST_FDI").unwrap_or_else(|_| "16 46".into());
    for code in codes.split_whitespace().map(|n| n.parse::<u8>().unwrap()) {
        let upper = code < 30;
        let z = if upper { -1.0 } else { 1.0 };
        let jaw = open_mesh(&demo_jaw(code, upper).unwrap(), "ply").unwrap();
        let opposing = open_mesh(&demo_jaw(code, !upper).unwrap(), "ply").unwrap();
        let component = |n: u8| {
            let slot = n % 10 + if matches!(n / 10, 2 | 3) { 8 } else { 0 };
            jaw.extract_component(slot as u32).unwrap()
        };
        let prep = component(code);
        let mut tracer = make_margin_tracer(&prep).unwrap();
        let seed = prep.extreme_vertex(0., 0., z);
        let margin = tracer
            .propose_margin(seed[0], seed[1], seed[2], 0., 0., z)
            .unwrap();
        tracer
            .set_profile(0.02, 0.2, 0.2, 60., -0.04, 0.34)
            .unwrap();
        let mesial = match code {
            11 | 31 => code + 10,
            21 | 41 => code - 10,
            _ => code - 1,
        };
        tracer.set_contact_scan(0, &component(mesial)).unwrap();
        if code % 10 != 8 {
            tracer.set_contact_scan(1, &component(code + 1)).unwrap();
        }
        tracer.set_contact_scan(2, &opposing).unwrap();
        let result = tracer
            .design_crown(
                margin.native_points().to_vec(),
                code,
                0.06,
                1.,
                0.5,
                0.5,
                0.08,
            )
            .unwrap();
        let report = tracer.contact_report();
        println!("{code} {report}");
        assert!(result.crown_closed());
        assert!(report.contains("对颌") && !report.contains("失败"));
    }
}
