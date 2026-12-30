//! Controlled closure of a measured excess antagonist gap.
use super::*;
use dentcraft_design::{AdaptParams, AdaptReport, DesignError};

const REPORT_TOLERANCE: f64 = 0.0005;
const MAX_LIFT: f64 = 0.35;

fn free_space(target: f64, gap: Option<f64>, budget: f64) -> Option<f64> {
    let excess = gap? - target;
    (target >= 0. && (REPORT_TOLERANCE..=budget).contains(&excess)).then_some(excess)
}

// A cusp's nearest sample can lie inside a long triangle. Use the inspection
// lattice and skip facets proven remote by the unsigned distance bound.
fn closest_pair(
    mesh: &TriMesh,
    offset: usize,
    scan: &TriMesh,
    bvh: &Bvh,
) -> Option<(DVec3, DVec3, f64)> {
    let mut distances = Vec::with_capacity(mesh.vertex_count() - offset);
    let mut best = (DVec3::ZERO, DVec3::ZERO, f64::INFINITY);
    for &p in &mesh.positions[offset..] {
        let hit = bvh.closest_point(scan, p)?;
        distances.push(hit.distance);
        if hit.distance < best.2 {
            best = (p, hit.point, hit.distance);
        }
    }
    for face in &mesh.triangles {
        if face.iter().any(|&i| (i as usize) < offset) {
            continue;
        }
        let p = face.map(|i| mesh.positions[i as usize]);
        let edge = (0..3)
            .map(|i| p[i].distance(p[(i + 1) % 3]))
            .fold(0., f64::max);
        if face
            .iter()
            .any(|&i| distances[i as usize - offset] - edge >= best.2)
        {
            continue;
        }
        for w in dentcraft_design::crown::face_samples(p) {
            if w.contains(&1.) {
                continue;
            }
            let q = p[0] * w[0] + p[1] * w[1] + p[2] * w[2];
            let hit = bvh.closest_point(scan, q)?;
            if hit.distance < best.2 {
                best = (q, hit.point, hit.distance);
            }
        }
    }
    best.2.is_finite().then_some(best)
}

/// Reject a grazing contact or a measurement on the cut edge of an open scan.
/// The four nearby rays must hit a continuous, outward-facing antagonist patch.
fn supported_contact(scan: &TriMesh, bvh: &Bvh, p: DVec3, dir: DVec3, gap: f64) -> bool {
    let x = dir.any_orthonormal_vector();
    let y = dir.cross(x);
    [DVec3::ZERO, x, -x, y, -y].iter().all(|&offset| {
        bvh.raycast(scan, p + 0.25 * offset, dir)
            .is_some_and(|hit| {
                (hit.t - gap).abs() <= 0.4
                    && scan
                        .triangle_cross(hit.triangle as usize)
                        .normalize_or_zero()
                        .dot(dir)
                        < -0.35
            })
    })
}

impl Prescription {
    /// DentCraft's zero travel budget runs the same face samples, thickness,
    /// crossing and topology checks and refreshes the thickness report only.
    fn measure_contacts(
        &self,
        crown: &mut Crown,
        inner: &InnerSurface,
        params: &BuildParams,
        settings: &AdaptParams,
    ) -> Result<(AdaptReport, Option<f64>), DesignError> {
        let settings = AdaptParams {
            max_move: 0.,
            ..*settings
        };
        self.adapt(crown, inner, params, &settings, false)
    }

    pub(super) fn recheck_contacts(&mut self, cache: &mut CrownBuildCache) -> Result<(), String> {
        let (r, gap) = self
            .measure_contacts(
                &mut cache.built,
                &cache.inner,
                &cache.build_params,
                &self.contacts,
            )
            .map_err(|e| format!("雕刻后牙冠复核失败，请检查厚度、接触与网格。{e}"))?;
        self.shadow_gap = gap;
        if self.local {
            self.fit_patch(
                &cache.inner,
                &cache.build_params,
                &mut cache.built,
                None,
                false,
            );
        } else if self.scans.iter().any(Option::is_some) {
            self.report = self.segmented_report(&r);
        } else {
            self.report = "缺少匹配的邻牙和对颌，未调整接触。".into();
        }
        Ok(())
    }

    pub(super) fn segmented_report(&self, r: &AdaptReport) -> String {
        let mm = |v: Option<f64>| v.map_or_else(|| "未提供".to_owned(), |v| format!("{v:.3} mm"));
        let target = self.contacts.proximal_contact;
        let clearance = self.contacts.occlusal_clearance;
        let mut notes = String::new();
        if [r.mesial_contact, r.distal_contact]
            .into_iter()
            .flatten()
            .any(|value| (value - target).abs() >= REPORT_TOLERANCE)
        {
            notes.push_str(&format!("。邻间距偏离目标 {target:.3} mm，请复核"));
        }
        if let Some(d) = r.min_occlusal_distance {
            if d <= clearance - REPORT_TOLERANCE {
                notes.push_str(&format!("。咬合间隙低于 {clearance:.3} mm，请复核"));
            } else if d >= clearance + REPORT_TOLERANCE {
                notes.push_str(&format!(
                    "。咬合间隙高于目标 {clearance:.3} mm，请复核对颌覆盖与配准"
                ));
            }
        }
        if !r.thickness_ok {
            notes.push_str("。接触调整受壁厚限制，请复核");
        }
        format!(
            "近中 {} · 远中 {} · 对颌 {}{notes}",
            mm(r.mesial_contact),
            mm(r.distal_contact),
            mm(r.min_occlusal_distance),
        )
    }

    /// Keep each segmented contact independent, including after a manual edit.
    /// A working contact must not be traded for a smaller occlusal residual.
    pub(super) fn occlusal_candidate(
        &self,
        crown: &Crown,
        original: &TriMesh,
        inner: &InnerSurface,
        params: &BuildParams,
        settings: &AdaptParams,
        (baseline, previous_shadow): (AdaptReport, Option<f64>),
    ) -> Option<(Crown, AdaptReport, Option<f64>)> {
        let (next, mut report, gap, _) = self.gap_candidate(
            crown,
            original,
            inner,
            params,
            settings,
            (baseline.min_occlusal_distance, previous_shadow),
        )?;
        let error = |v: f64| (v - settings.proximal_contact).abs();
        for (old, new) in [
            (baseline.mesial_contact, report.mesial_contact),
            (baseline.distal_contact, report.distal_contact),
        ] {
            if old.is_some_and(|d| {
                new.is_none_or(|v| {
                    !v.is_finite() || (error(v) >= REPORT_TOLERANCE && error(v) > error(d))
                })
            }) {
                return None;
            }
        }
        report.thickness_ok &= baseline.thickness_ok;
        Some((next, report, gap))
    }

    /// Close only verified positive free space. The minimum distance to the
    /// opposing mesh is 1-Lipschitz, so bounding *every* vertex's displacement
    /// by the measured surplus gives a conservative first step, even between
    /// samples of the deformation field. Certify the result independently.
    pub(super) fn gap_candidate(
        &self,
        crown: &Crown,
        original: &TriMesh,
        inner: &InnerSurface,
        params: &BuildParams,
        settings: &AdaptParams,
        (measured, previous_shadow): (Option<f64>, Option<f64>),
    ) -> Option<(Crown, AdaptReport, Option<f64>, bool)> {
        let scan = self.scans[2].as_ref()?;
        let target = settings.occlusal_clearance;
        let budget = settings.max_move;
        let surplus = free_space(target, measured, budget)?;
        let measured = measured?;
        let mesh = &crown.mesh;
        let offset = inner.mesh.vertex_count();
        let axis = inner.axis.try_normalize()?;
        let bvh = self.scan_bvh(2)?;
        let (seed, nearest, distance) = closest_pair(mesh, offset, scan, bvh)?;
        let dir = (nearest - seed).try_normalize()?;
        let excess = surplus.min(distance - target);
        // On an inclined cusp the vertical envelope may appear clear while
        // the 3D gap is too tight. Correct it away from the antagonist only
        // when the nearest surface is in front and the final gap is verified.
        let retract = self.local && excess <= -REPORT_TOLERANCE;
        if dir.dot(axis) < 0.6
            || (!retract && excess < REPORT_TOLERANCE)
            || (!self.local && distance > measured + 0.05)
            || !supported_contact(scan, bvh, seed, dir, distance)
        {
            return None;
        }

        // Start the falloff above the highest point of the cervical bridge.
        // Move the whole cusp tip together instead of pulling one vertex.
        let collar = mesh
            .triangles
            .iter()
            .filter(|face| face.iter().any(|&v| (v as usize) < offset))
            .flatten()
            .filter(|&&v| v as usize >= offset)
            .map(|&v| mesh.positions[v as usize].dot(axis))
            .max_by(f64::total_cmp)?;
        let height = seed.dot(axis) - collar;
        if height < 1.5 {
            return None;
        }
        let radius = (1.5 * settings.influence_radius).clamp(1.8, 3.5);
        let smooth = |x: f64| {
            let t = x.clamp(0., 1.);
            t * t * (3. - 2. * t)
        };
        let shift = dir * (excess - 0.0001).clamp(-MAX_LIFT, MAX_LIFT);
        let mut next = crown.clone();
        for (i, p) in next.mesh.positions.iter_mut().enumerate().skip(offset) {
            let weight = smooth((radius - p.distance(seed)) / (radius - 0.3))
                * smooth((p.dot(axis) - collar - 0.5) / (height - 0.5));
            if weight > 0. {
                *p += shift * weight;
                if p.distance(*original.positions.get(i)?) > budget + 1e-9 {
                    return None;
                }
            }
        }
        // The vendor validates the candidate in its own polar frame. Compare
        // to the accepted input as well, to detect local folds across the step.
        if (inner.mesh.triangles.len()..mesh.triangles.len()).any(|i| {
            let before = mesh.triangle_cross(i);
            next.mesh.triangle_cross(i).dot(before) <= 0.5 * before.length_squared()
        }) {
            return None;
        }
        let (report, gap) = self
            .measure_contacts(&mut next, inner, params, settings)
            .ok()?;
        let actual = report.min_occlusal_distance?;
        if !(target..measured).contains(&actual)
            || (actual - target).abs() >= (distance - target).abs()
            || (previous_shadow.is_some() && gap.is_none())
            || gap.is_some_and(|v| v < previous_shadow.unwrap_or(0.).min(0.))
        {
            return None;
        }
        // A residual on one side must not hide a new infringement on the other.
        if gap.is_some_and(|v| v < 0.) {
            let relative = |gap: Option<f64>| {
                gap.map(|d| d + (self.contacts.proximal_contact - settings.proximal_contact))
            };
            let before = self.shadow_measurement(mesh, offset).map(relative);
            let after = self.shadow_measurement(&next.mesh, offset).map(relative);
            if before.into_iter().zip(after).any(|(old, new)| {
                (old.is_some() && new.is_none())
                    || new.is_some_and(|d| d < old.unwrap_or(0.).min(0.))
            }) {
                return None;
            }
        }
        Some((next, report, gap, retract))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plane(center: DVec3, size: f64) -> TriMesh {
        let x = size * DVec3::X;
        let y = size * DVec3::Y;
        TriMesh::new(
            vec![
                center - x - y,
                center + x - y,
                center + x + y,
                center - x + y,
            ],
            vec![[0, 1, 2], [0, 2, 3]],
        )
    }

    #[test]
    fn closest_pair_checks_face_interior_and_ignores_the_lining() {
        let scan = plane(DVec3::ZERO, 0.05);
        let bvh = Bvh::build(&scan);
        let crown = TriMesh::new(
            vec![
                DVec3::ZERO,
                DVec3::new(-1., -1., 0.34),
                DVec3::new(1., -1., 0.34),
                DVec3::new(0., 2., 0.34),
            ],
            vec![[1, 2, 3], [0, 2, 1]],
        );
        let (p, q, distance) = closest_pair(&crown, 1, &scan, &bvh).unwrap();
        assert!((distance - 0.34).abs() < 1e-12);
        assert!((p - q - 0.34 * DVec3::Z).length() < 1e-12);
    }

    #[test]
    fn no_lift_for_unmeasured_unsafe_or_unreachable_contacts() {
        for gap in [
            None,
            Some(f64::NAN),
            Some(-0.1),
            Some(0.3),
            Some(0.3401),
            Some(2.),
        ] {
            assert!(free_space(0.34, gap, 1.4).is_none());
        }
        assert!(free_space(-0.1, Some(0.5), 1.4).is_none());
        assert!(free_space(0.34, Some(0.5), 0.).is_none());
    }

    #[test]
    fn support_rejects_cut_edges_and_reversed_scans() {
        let mut scan = plane(DVec3::ZERO, 1.);
        let bvh = Bvh::build(&scan);
        let p = DVec3::Z * 0.6;
        assert!(supported_contact(&scan, &bvh, p, -DVec3::Z, 0.6));
        assert!(!supported_contact(
            &scan,
            &bvh,
            p + 0.9 * DVec3::X,
            -DVec3::Z,
            0.6
        ));
        for face in &mut scan.triangles {
            face.swap(1, 2);
        }
        assert!(!supported_contact(
            &scan,
            &Bvh::build(&scan),
            p,
            -DVec3::Z,
            0.6
        ));
    }

    #[test]
    fn manual_target_uses_current_shell_and_the_requested_clearance() {
        use dentcraft_design::{inner_surface, prepared_stump, synthetic::crown_template};
        let die = prepared_stump(&Default::default()).unwrap();
        let inner = inner_surface(
            &die.mesh,
            &die.region,
            &die.margin,
            die.axis,
            &InnerSurfaceParams {
                grid_step: 0.1,
                ..Default::default()
            },
        )
        .unwrap();
        let (template, cervical) = crown_template(3.5, 6.0, 64, 16).unwrap();
        let pose = auto_placement(&inner, &template, &cervical, die.axis, None);
        let params = BuildParams::new(0.5, 0.5);
        let mut crown = build_crown(&inner, &template, &cervical, pose, &params).unwrap();
        let tip = *crown
            .mesh
            .positions
            .iter()
            .max_by(|p, q| p.z.total_cmp(&q.z))
            .unwrap();
        let mut scan = plane(tip + 0.66 * DVec3::Z, 10.);
        for face in &mut scan.triangles {
            face.swap(1, 2);
        }
        let rx = Prescription {
            scans: [None, None, Some(scan)],
            contacts: AdaptParams {
                occlusal_clearance: 0.66,
                ..Default::default()
            },
            ..Prescription::default()
        };
        let settings = AdaptParams {
            occlusal_clearance: 0.48,
            max_move: 0.35,
            ..rx.contacts
        };
        let start = crown.mesh.clone();
        let baseline = rx
            .adapt(&mut crown, &inner, &params, &settings, false)
            .unwrap();
        assert_eq!(start.positions, crown.mesh.positions);
        let (adjusted, report, _) = rx
            .occlusal_candidate(&crown, &start, &inner, &params, &settings, baseline)
            .unwrap();
        let gap = report.min_occlusal_distance.unwrap();
        assert!((0.48..0.4805).contains(&gap), "{gap}");
        assert_eq!(adjusted.mesh.triangles, start.triangles);
        assert_eq!(
            adjusted.mesh.positions[..inner.mesh.vertex_count()],
            inner.mesh.positions
        );
        assert!(
            adjusted
                .mesh
                .positions
                .iter()
                .zip(start.positions)
                .all(|(&q, p)| q.distance(p) <= settings.max_move)
        );
    }

    #[test]
    fn paired_26_closes_excess_gap_without_losing_proximal_contacts() {
        let arch = open_mesh(&demo_jaw(26, true).unwrap(), "ply").unwrap();
        let antagonist = open_mesh(&demo_jaw(26, false).unwrap(), "ply").unwrap();
        let info: serde_json::Value = serde_json::from_str(&arch.analyze_for_tooth(26)).unwrap();
        let component = |fdi| {
            let tooth = info["teeth"]
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["fdi"] == fdi)
                .unwrap();
            arch.extract_component(tooth["component"].as_u64().unwrap() as u32)
                .unwrap()
        };
        let prep = component(26);
        let mut tracer = make_margin_tracer(&prep).unwrap();
        let seed = prep.extreme_vertex(0., 0., -1.);
        let margin = tracer
            .propose_margin(seed[0], seed[1], seed[2], 0., 0., -1.)
            .unwrap();
        tracer
            .set_profile(0.02, 0.2, 0.2, 60., -0.04, 0.34)
            .unwrap();
        tracer
            .set_manufacturing(true, Some(0.5), 0.5, 0.5, None)
            .unwrap();
        tracer.set_contact_scan(0, &component(25)).unwrap();
        tracer.set_contact_scan(1, &component(27)).unwrap();
        tracer.set_contact_scan(2, &antagonist).unwrap();
        let designed = tracer
            .design_crown(
                margin.native_points().to_vec(),
                26,
                0.06,
                1.,
                0.5,
                0.5,
                0.08,
            )
            .unwrap();
        assert!(designed.crown_closed());
        let report = tracer.contact_report();
        println!("{report}");
        let cache = tracer.crown_cache.as_mut().unwrap();
        let crown = &cache.built.mesh;
        let bvh = Bvh::build(&antagonist.mesh);
        let measured = crown.positions[cache.outer_offset..]
            .iter()
            .map(|&p| bvh.closest_point(&antagonist.mesh, p).unwrap().distance)
            .reduce(f64::min)
            .unwrap();
        println!("Nearest vertex to opposing triangle {measured:.6} mm");
        println!(
            "Shadow residual {:?}, sides {:?}",
            tracer.prescription.shadow_gap,
            tracer
                .prescription
                .shadow_measurement(crown, cache.outer_offset)
        );
        assert!((0.34..0.3405).contains(&measured));
        assert_eq!(
            crown.positions[..cache.outer_offset],
            cache.inner.mesh.positions
        );
        let before = crown.positions.clone();
        tracer.prescription.recheck_contacts(cache).unwrap();
        assert_eq!(cache.built.mesh.positions, before);
        assert_eq!(tracer.prescription.report, report);

        // The same actual shell with an unsegmented vertical measurement.
        // No proximal samples on this fixture, so the report must say so.
        let tip = *before[cache.outer_offset..]
            .iter()
            .min_by(|p, q| p.z.total_cmp(&q.z))
            .unwrap();
        let mut local = Prescription {
            local: true,
            scans: [None, None, Some(plane(tip - DVec3::Z * 0.6, 20.))],
            contacts: tracer.prescription.contacts,
            ..Prescription::default()
        };
        let mut candidate = cache.built.clone();
        local.fit(&cache.inner, &cache.build_params, &mut candidate);
        println!("{}", local.report);
        assert!(local.report.contains("对颌 0.340 mm"));
        assert!(local.report.contains("邻面估计 无读数"));
        assert!(candidate.mesh.is_closed());
        for face in &candidate.mesh.triangles {
            if face.iter().any(|&i| (i as usize) < cache.outer_offset) {
                for &i in face {
                    assert_eq!(candidate.mesh.positions[i as usize], before[i as usize]);
                }
            }
        }
        assert!(report.contains("近中 -0.040 mm · 远中 -0.040 mm · 对颌 0.340 mm"));
    }
}
