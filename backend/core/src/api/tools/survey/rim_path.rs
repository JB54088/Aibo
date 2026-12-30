//! Search is read-only. Rank the current cervical seam against the same
//! neighbour faces in each direction; only an explicit full rebuild can
//! certify the new offset ledge, intaglio and crown.
use super::*;
use crate::api::{
    CrownBuildCache, DesignResult, Prescription, manufacturing::Shadow, placement_array,
};
use serde::Serialize;

const LIMIT: f64 = 0.0005; // Same numerical residual as the manufacturing report.
const MAX_TILT: f64 = 15.;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Advice {
    axis: Option<[f64; 3]>,
    before: Option<f64>,
    after: Option<f64>,
    margin_depth: Option<f64>,
    tilt: f64,
    tested: usize,
    feasible: usize,
    message: &'static str,
}

#[derive(Debug, Clone, Copy, Default)]
struct Sample {
    minima: [Option<f64>; 2],
}

impl Sample {
    fn measure(field: &Shadow, rim: &[DVec3], target: f64) -> Self {
        let mut result = Self::default();
        for &p in rim {
            let gap = field.clearance(p, target).0;
            if gap.is_finite() {
                let d = &mut result.minima[field.side(p)];
                *d = Some(d.map_or(gap, |old| old.min(gap)));
            }
        }
        result
    }

    fn worst(self) -> Option<f64> {
        self.minima.into_iter().flatten().reduce(f64::min)
    }

    fn retains(self, previous: Self) -> bool {
        self.minima
            .into_iter()
            .zip(previous.minima)
            .all(|(new, old)| match (new, old) {
                (None, None) => true,
                (None, Some(_)) => false,
                (Some(d), _) => d.is_finite() && d >= old.unwrap_or(0.).min(-LIMIT),
            })
    }

    fn improves(self, previous: Self) -> bool {
        self.retains(previous)
            && self
                .worst()
                .zip(previous.worst())
                .is_some_and(|(after, before)| {
                    before < -LIMIT && (after >= -LIMIT || after > before + LIMIT)
                })
    }
}

// The seam is defined by mixed intaglio/cap triangles, not an arbitrary
// height band, and can have a different vertex count after reconstruction.
fn seam(c: &CrownBuildCache) -> Vec<DVec3> {
    let mut points = Vec::new();
    let mut seen = vec![false; c.built.mesh.vertex_count()];
    for triangle in &c.built.mesh.triangles {
        if triangle.iter().all(|&id| (id as usize) >= c.outer_offset) {
            continue;
        }
        for &id in triangle {
            let i = id as usize;
            if i >= c.outer_offset && !seen[i] {
                seen[i] = true;
                points.push(c.built.mesh.positions[i]);
            }
        }
    }
    points
}

#[derive(Clone, Copy)]
struct Direction {
    axis: DVec3,
    tilt: f64,
    azimuth: f64,
    gap: f64,
}

impl Direction {
    fn priority(&self, other: &Self) -> std::cmp::Ordering {
        if self.gap >= -LIMIT && other.gap >= -LIMIT {
            self.tilt
                .total_cmp(&other.tilt)
                .then(other.gap.total_cmp(&self.gap))
        } else {
            other.gap.total_cmp(&self.gap)
        }
    }
}

struct Survey<'a> {
    tracer: &'a MarginTracerHandle,
    cache: &'a CrownBuildCache,
    field: &'a Shadow,
    region: Vec<u32>,
    margin: &'a Margin,
    points: Vec<DVec3>,
    target: f64,
    before: Sample,
}

impl<'a> Survey<'a> {
    fn start(tracer: &'a MarginTracerHandle) -> Result<Self, &'static str> {
        let cache = tracer.crown_cache.as_ref().ok_or("请先生成牙冠")?;
        let margin = tracer.margin.as_ref().ok_or("没有可用的边缘线")?;
        let rx = &tracer.prescription;
        let field = rx
            .shadow
            .as_ref()
            .filter(|_| rx.process.block)
            .ok_or("未启用邻牙倒凹检查或缺少可信邻面，无法搜索就位道")?;
        let axis = cache.inner.axis;
        if !axis.abs_diff_eq(DVec3::from_array(tracer.axis), 1e-10)
            || tracer.pending_prescription.is_some()
            || cache.stroke_active
            || !cache.undo.is_empty()
            || cache.paint.has_protection()
            || placement_array(&cache.placement) != placement_array(&cache.base_placement)
        {
            return Err("方向、位置或牙冠编辑已经改变。请先保存草稿并恢复自动就位的未编辑牙冠");
        }
        let target = rx.contacts.proximal_contact;
        let points = seam(cache);
        let before = Sample::measure(field, &points, target);
        let mut region = tracer
            .preparation(margin, axis)
            .map_err(|_| "原预备体区域无效")?;
        region.sort_unstable();
        Ok(Self {
            tracer,
            cache,
            field,
            region,
            margin,
            points,
            target,
            before,
        })
    }

    fn seating(&self, axis: DVec3) -> Option<f64> {
        let mut blocked = false;
        let checked = seating_check(
            &self.tracer.mesh,
            &self.region,
            &self.margin.points,
            axis,
            &InnerSurfaceParams::default(),
            |_| blocked = true,
        )
        .ok()?;
        if blocked {
            return None;
        }
        let center = self.margin.points.iter().sum::<DVec3>() / self.margin.points.len() as f64;
        let hit = self
            .tracer
            .bvh
            .raycast(&self.tracer.mesh, center + axis * 50., -axis)?;
        let mut region = self.tracer.tracer.region(self.margin, hit.point);
        region.sort_unstable();
        (region == self.region).then_some(checked.depth)
    }

    fn evaluate(&self, axis: DVec3) -> Option<(f64, Shadow)> {
        let shadow = self.field.reproject(axis, &self.cache.inner_margin)?;
        let sample = Sample::measure(&shadow, &self.points, self.target);
        sample
            .improves(self.before)
            .then_some((sample.worst()?, shadow))
    }

    fn suggest(&self, max_tilt: f64) -> Advice {
        let mut advice = Advice {
            before: self.before.worst(),
            axis: None,
            after: None,
            margin_depth: None,
            tilt: 0.,
            tested: 0,
            feasible: 0,
            message: "搜索范围内没有兼顾预备体与已测邻面的改善方向，已保留原冠。请复核邻面和边缘线。",
        };
        if advice.before.is_none_or(|d| d >= -LIMIT) {
            advice.message = if advice.before.is_none() {
                "邻牙扫描没有覆盖固定颈缘，无法可靠测量"
            } else {
                "已测固定颈缘未超出目标，无需更改就位道"
            };
            return advice;
        }
        let (x, y, z) = self.field.orientation();
        let mut evaluate = |tilt: f64, azimuth: f64| -> Option<Direction> {
            if tilt <= 0. || tilt > max_tilt {
                return None;
            }
            advice.tested += 1;
            let theta = tilt.to_radians();
            let phi = azimuth.to_radians();
            let axis =
                (z * theta.cos() + (x * phi.cos() + y * phi.sin()) * theta.sin()).normalize();
            let (gap, _) = self.evaluate(axis)?;
            Some(Direction {
                axis,
                tilt,
                azimuth,
                gap,
            })
        };
        // Rank improvement first, then pay for DentCraft's full prep survey.
        let mut ranked = Vec::new();
        for tilt in [0.5_f64, 1., 2., 3., 4., 5., 6., 7.5, 9., 11., 13., 15.] {
            let tilt = tilt.min(max_tilt);
            ranked.extend((0..16).filter_map(|i| evaluate(tilt, 22.5 * i as f64)));
            if tilt >= max_tilt {
                break;
            }
        }
        // Prefer clearance, then the smallest useful partial correction.
        // The improvement scale ranks proposals only. It never certifies
        // seating or changes the acceptance tolerances in Review.
        let initial = self.before.worst().unwrap();
        // For partial candidates prefer the smallest tilt reducing at least
        // one fifth of the shortfall (or 10 micrometres). Smaller gains still
        // compete if no such candidate passes the preparation survey.
        let progress = initial + (-0.2 * initial).max(0.01);
        ranked.sort_by(|a, b| {
            if a.gap < -LIMIT && b.gap < -LIMIT && a.gap >= progress && b.gap >= progress {
                a.tilt.total_cmp(&b.tilt).then(b.gap.total_cmp(&a.gap))
            } else {
                a.priority(b)
            }
        });
        let Some((mut best, mut depth)) = ranked
            .into_iter()
            .find_map(|d| self.seating(d.axis).map(|n| (d, n)))
        else {
            return advice;
        };
        advice.feasible += 1;
        // Refine a clear solution toward the original axis. If there is only
        // a partial solution, do not chase the extreme prep limit: this can
        // force the opposite flank against the neighbouring tooth.
        let mut ranked_more = Vec::new();
        for scale in [1., 0.5, 0.25, 0.125] {
            if best.gap < -LIMIT {
                break;
            }
            for dt in [-0.5, 0.] {
                for da in [-11.25, 0., 11.25] {
                    if dt == 0. && da == 0. {
                        continue;
                    }
                    if let Some(d) = evaluate(best.tilt + dt * scale, best.azimuth + da * scale) {
                        ranked_more.push(d);
                    }
                }
            }
            ranked_more.sort_by(Direction::priority);
            for d in ranked_more.drain(..) {
                if !d.priority(&best).is_lt() {
                    break;
                }
                if let Some(n) = self.seating(d.axis) {
                    best = d;
                    depth = n;
                    advice.feasible += 1;
                    break;
                }
            }
        }
        advice.axis = Some(best.axis.to_array());
        advice.tilt = best.tilt;
        advice.after = Some(best.gap);
        advice.margin_depth = Some(depth);
        advice.message = if best.gap >= -LIMIT {
            "当前颈缘在候选方向上预计可通过。应用后将重新生成并复测，尚未更改原冠。"
        } else {
            "候选方向预计减小干涉，仍有超限。需复核边缘线和邻面，尚未更改原冠。"
        };
        advice
    }
}

#[wasm_bindgen]
impl MarginTracerHandle {
    pub fn suggest_rim_axis(&self, max_tilt_deg: f64) -> Result<String, JsValue> {
        if !max_tilt_deg.is_finite() || max_tilt_deg <= 0. || max_tilt_deg > MAX_TILT {
            return Err(JsValue::from_str("颈缘搜索角度应大于 0° 且不超过 15°"));
        }
        let survey = Survey::start(self).map_err(JsValue::from_str)?;
        Ok(serde_json::to_string(&survey.suggest(max_tilt_deg)).unwrap())
    }
}

/// Reuse the scan data and immutable BVHs. Discard derived segmentation,
/// contact and clearance caches; restore all of them if the rebuild fails.
impl MarginTracerHandle {
    fn with_trial_axis<T, E>(
        &mut self,
        axis: DVec3,
        trial: impl FnOnce(&mut Self) -> Result<T, E>,
    ) -> Result<T, E> {
        let old_axis = std::mem::replace(&mut self.axis, axis.to_array());
        let margin = self.margin.clone();
        let cache = self.crown_cache.take();
        let mut rx = std::mem::take(&mut self.prescription);
        self.prescription = Prescription {
            process: rx.process,
            local: rx.local,
            profile: rx.profile,
            contacts: rx.contacts,
            scans: std::mem::take(&mut rx.scans),
            scan_indexes: std::mem::take(&mut rx.scan_indexes),
            ..Prescription::default()
        };
        let result = trial(self);
        if result.is_err() {
            rx.scans = std::mem::take(&mut self.prescription.scans);
            rx.scan_indexes = std::mem::take(&mut self.prescription.scan_indexes);
            self.prescription = rx;
            self.axis = old_axis;
            self.margin = margin;
            self.crown_cache = cache;
        }
        result
    }
}

impl Sample {
    fn shell(field: &Shadow, c: &CrownBuildCache, target: f64) -> Self {
        Self {
            minima: field.visit(&c.built.mesh, c.outer_offset, target, |_, _, _| {}),
        }
    }
}

/// Independently check the seated contacts. A smaller cervical shadow must
/// not buy an unreported penetration on the opposing jaw or either flank.
#[derive(Debug)]
struct Seated {
    proximal: Sample,
    occlusal: Option<f64>,
}

impl Seated {
    fn measure(rx: &Prescription, c: &CrownBuildCache) -> Result<Self, &'static str> {
        let settings = dentcraft_design::AdaptParams {
            max_move: 0.,
            ..rx.contacts
        };
        let (r, _) = rx
            .adapt(
                &mut c.built.clone(),
                &c.inner,
                &c.build_params,
                &settings,
                false,
            )
            .map_err(|_| "静态咬合或厚度检查失败，已保留原冠")?;
        if !r.thickness_ok || rx.scans[2].is_some() && r.min_occlusal_distance.is_none() {
            return Err("厚度检查失败或缺少对颌间隙，已保留原冠");
        }
        let gaps = if rx.local {
            rx.local_gaps(&c.built.mesh, c.outer_offset)
        } else {
            [r.mesial_contact, r.distal_contact]
        };
        Ok(Self {
            proximal: Sample {
                minima: gaps.map(|d| d.map(|v| v - settings.proximal_contact)),
            },
            occlusal: r
                .min_occlusal_distance
                .map(|v| v - settings.occlusal_clearance),
        })
    }

    fn verify(&self, before: &Self) -> Result<(), &'static str> {
        if !self.proximal.retains(before.proximal) {
            return Err("实测近远中邻面干涉加重或覆盖丢失，已保留原冠");
        }
        if before.occlusal.is_some_and(|old| {
            self.occlusal
                .is_none_or(|d| !d.is_finite() || d < old.min(-LIMIT))
        }) {
            return Err("实测对颌间隙不足或咬合干涉加重，已保留原冠");
        }
        Ok(())
    }
}

struct Review {
    seated: Seated,
    inner_margin: Vec<DVec3>,
    before: Sample,
    before_full: Sample,
    projected: Shadow,
    target: f64,
    original_margin: Vec<DVec3>,
    local: [bool; 2],
}

impl Review {
    fn prepare(s: &Survey<'_>, axis: DVec3) -> Result<Self, &'static str> {
        if axis.angle_between(s.cache.inner.axis).to_degrees() > MAX_TILT + 1e-9
            || s.seating(axis).is_none()
        {
            return Err("候选方向超出搜索范围或预备体就位检查未通过，已保留原冠");
        }
        let (_, projected) = s
            .evaluate(axis)
            .ok_or("当前邻牙和固定颈缘下，候选方向未改善干涉，已保留原冠")?;
        Ok(Self {
            before: s.before,
            seated: Seated::measure(&s.tracer.prescription, s.cache)?,
            inner_margin: s.cache.inner_margin.clone(),
            before_full: Sample::shell(s.field, s.cache, s.target),
            projected,
            target: s.target,
            original_margin: s.margin.points.clone(),
            local: std::array::from_fn(|i| s.tracer.prescription.local_surface(i).is_some()),
        })
    }

    fn verify(&self, tracer: &MarginTracerHandle) -> Result<(), &'static str> {
        let rx = &tracer.prescription;
        let c = tracer
            .crown_cache
            .as_ref()
            .ok_or("重建未产生新牙冠，已保留原冠")?;
        if c.inner_margin != self.inner_margin
            || tracer
                .margin
                .as_ref()
                .is_none_or(|m| m.points != self.original_margin)
        {
            return Err("候选方向需要改变原边缘线，已保留原冠");
        }
        let rebuilt = rx.shadow.as_ref().ok_or("重建后缺少邻牙覆盖，已保留原冠")?;
        if rebuilt.orientation().0.dot(self.projected.orientation().0) <= 0.
            || (0..2).any(|i| self.local[i] && rx.local_surface(i).is_none())
        {
            return Err("重建后近远中邻面缺失或方向不一致，已保留原冠");
        }
        // The new ledge can differ from the prediction. Certify both
        // the unchanged source triangles and any newly recovered evidence.
        let points = seam(c);
        for field in [&self.projected, rebuilt] {
            let after = Sample::measure(field, &points, self.target);
            if !after.improves(self.before) {
                return Err("实测固定颈缘未改善或邻面覆盖丢失，已保留原冠");
            }
            if !Sample::shell(field, c, self.target).retains(self.before_full) {
                return Err("实测冠体路径干涉增大或邻面覆盖丢失，已保留原冠");
            }
        }
        Seated::measure(rx, c)?.verify(&self.seated)
    }
}

#[wasm_bindgen]
impl MarginTracerHandle {
    /// Deliberately separate from the read-only search. Recompute all checks
    /// even for a direction supplied directly by the caller.
    #[allow(clippy::too_many_arguments)]
    pub fn apply_rim_axis(
        &mut self,
        ax: f64,
        ay: f64,
        az: f64,
        cement_gap: f64,
        seal_width: f64,
        min_occlusal: f64,
        min_wall: f64,
        grid_step: f64,
    ) -> Result<DesignResult, JsValue> {
        let axis = unit(DVec3::new(ax, ay, az))?;
        let survey = Survey::start(self).map_err(JsValue::from_str)?;
        let tooth = survey.cache.fdi.code();
        let build = &survey.cache.build_params;
        if build.min_occlusal != min_occlusal || build.min_wall != min_wall {
            return Err(JsValue::from_str(
                "最小厚度参数已更改，请先按新处方生成牙冠",
            ));
        }
        let review = Review::prepare(&survey, axis).map_err(JsValue::from_str)?;
        // Start from the accepted automatic anatomy and pose. The intaglio,
        // offset ledge, thickness and contact corrections are rebuilt for the
        // new axis. The same fitted template is replayable by the worker.
        let source = self.fitted_template();
        self.with_trial_axis(axis, |trial| {
            let points = review
                .original_margin
                .iter()
                .flat_map(|p| p.to_array())
                .collect();
            let result = trial.generate(
                points,
                tooth,
                cement_gap,
                seal_width,
                min_occlusal,
                min_wall,
                grid_step,
                source,
                None,
            )?;
            if !result.crown_closed() {
                return Err(JsValue::from_str("重建牙冠未封闭，已保留原冠"));
            }
            review.verify(trial).map_err(JsValue::from_str)?;
            crate::api::crown_quality::check_surface(
                &trial.crown_cache.as_ref().unwrap().built.mesh,
            )?;
            Ok(result)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{demo_jaw, make_margin_tracer, open_mesh};

    #[test]
    fn loss_of_coverage_or_worsening_another_flank_is_not_improvement() {
        let old = Sample {
            minima: [Some(-0.2), Some(0.04)],
        };
        for minima in [
            [None, Some(0.06)],
            [Some(-0.1), None],
            [Some(-0.12), Some(-0.01)],
            [Some(0.), Some(f64::NAN)],
        ] {
            assert!(!Sample { minima }.improves(old));
        }
        assert!(
            Sample {
                minima: [Some(-0.11), Some(0.)]
            }
            .improves(old)
        );
        assert!(
            Sample {
                minima: [Some(0.01), Some(0.)]
            }
            .improves(old)
        );
    }

    #[test]
    fn a_clearer_path_must_not_create_a_seated_interference() {
        let measured = |opposing, flank| Seated {
            proximal: Sample {
                minima: [Some(-0.02), flank],
            },
            occlusal: opposing,
        };
        let old = measured(Some(0.01), Some(0.02));
        assert!(measured(None, Some(0.)).verify(&old).is_err());
        assert!(measured(Some(-0.01), Some(0.)).verify(&old).is_err());
        assert!(measured(Some(0.), Some(-0.01)).verify(&old).is_err());
        assert!(measured(Some(0.), Some(0.)).verify(&old).is_ok());
    }

    #[test]
    fn survey_uses_a_real_ledge_and_trial_rejection_restores_design() {
        let arch = open_mesh(&demo_jaw(16, true).unwrap(), "ply").unwrap();
        let prep = arch.extract_component(6).unwrap();
        let mut tracer = make_margin_tracer(&prep).unwrap();
        let s = prep.extreme_vertex(0., 0., -1.);
        let margin = tracer
            .propose_margin(s[0], s[1], s[2], 0., 0., -1.)
            .unwrap()
            .native_points()
            .to_vec();
        tracer
            .set_profile(0.02, 0.2, 0.2, 60., -0.04, 0.34)
            .unwrap();
        tracer
            .design_crown(margin, 16, 0.06, 1., 0.5, 0.5, 0.08)
            .unwrap();
        let c = tracer.crown_cache.as_ref().unwrap();
        let old_axis = tracer.axis;
        let old_points = c.built.mesh.positions.clone();
        let old_curve = tracer.margin.as_ref().unwrap().points.clone();
        // A two-face rectangular overhang lies above the most prominent
        // point of this generated ledge and intrudes 0.12 mm horizontally.
        let z = c.inner.axis;
        let y = z.cross(DVec3::X).normalize();
        let x = y.cross(z);
        let center = c.inner_margin.iter().sum::<DVec3>() / c.inner_margin.len() as f64;
        let width = seam(c)
            .iter()
            .map(|p| (*p - center).dot(x))
            .reduce(f64::max)
            .unwrap()
            - 0.12;
        let corner = |a: f64, b: f64| center + width * x + a * y + b * z;
        let wall = TriMesh::new(
            vec![
                corner(-8., 2.),
                corner(8., 2.),
                corner(8., 4.),
                corner(-8., 4.),
            ],
            vec![[0, 1, 2], [0, 2, 3]],
        );
        let rx = &mut tracer.prescription;
        rx.process.block = true;
        rx.scans[0] = Some(wall);
        rx.shadow = Shadow::from_scan(rx, &c.inner, c.fdi, &tracer.mesh);
        let survey = Survey::start(&tracer).unwrap();
        let suggested = survey.suggest(8.);
        let axis = DVec3::from_array(suggested.axis.expect("a measured improvement"));
        assert!(suggested.after.unwrap() > suggested.before.unwrap());
        assert!(suggested.tilt > 0. && suggested.tilt <= 8.);
        assert!(survey.seating(axis).is_some());
        assert_eq!(tracer.axis, old_axis);
        assert_eq!(c.built.mesh.positions, old_points);
        let failure = tracer.with_trial_axis(axis, |trial| {
            assert!(trial.crown_cache.is_none());
            assert!(trial.prescription.shadow.is_none());
            assert!(trial.prescription.scans[0].is_some());
            trial.margin = None;
            trial.prescription.process.block = false;
            Err::<(), _>("rejected")
        });
        assert!(failure.is_err());
        assert_eq!(tracer.axis, old_axis);
        assert_eq!(
            tracer.crown_cache.as_ref().unwrap().built.mesh.positions,
            old_points
        );
        assert_eq!(tracer.margin.as_ref().unwrap().points, old_curve);
        assert!(tracer.prescription.process.block);
        assert!(tracer.prescription.scans[0].is_some());
        assert_eq!(
            Survey::start(&tracer).unwrap().before.worst(),
            suggested.before
        );
    }
}
