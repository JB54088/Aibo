//! Additional constraints expressed in the insertion frame, in millimetres.
use super::*;
use dentcraft_design::DesignError;
use std::collections::BTreeMap;

#[derive(Default, Clone, Copy)]
pub(super) struct Process {
    pub block: bool,
    pub groove: Option<[f64; 3]>,
    pub bur: Option<f64>,
}

fn checked_groove(
    width: Option<f64>,
    gingival: f64,
    top: f64,
) -> Result<Option<[f64; 3]>, JsValue> {
    if width.is_some_and(|w| {
        !(0.01..=5.).contains(&w)
            || !(0.0..=5.).contains(&gingival)
            || !(0.0..=5.).contains(&top)
            || gingival + top <= 0.
    }) {
        return Err(JsValue::from_str("请检查开沟宽度和向龈端、向颌面距离"));
    }
    Ok(width.map(|w| [w, gingival, top]))
}

#[wasm_bindgen]
impl MarginTracerHandle {
    /// Omit the radius for printing. A missing width disables the entire groove.
    pub fn set_manufacturing(
        &mut self,
        block: bool,
        width: Option<f64>,
        gingival: f64,
        top: f64,
        bur: Option<f64>,
    ) -> Result<(), JsValue> {
        if bur.is_some_and(|r| !(0.01..=5.).contains(&r)) {
            return Err(JsValue::from_str("切削车针半径应为 0.01–5 mm"));
        }
        let groove = checked_groove(width, gingival, top)?;
        let next = self
            .pending_prescription
            .as_mut()
            .unwrap_or(&mut self.prescription);
        next.process = Process { block, groove, bur };
        Ok(())
    }

    pub fn manufacturing_report(&self) -> String {
        let Some(cache) = &self.crown_cache else {
            return String::new();
        };
        self.report_with_groove(
            &cache.inner,
            &cache.built.mesh.positions[cache.outer_offset..],
            self.prescription.process.groove,
        )
    }

    /// Recheck the current sculpted crown without rebuilding the shell or losing undo.
    pub fn update_groove(
        &mut self,
        width: Option<f64>,
        gingival: f64,
        top: f64,
    ) -> Result<String, JsValue> {
        self.commit_groove(None, checked_groove(width, gingival, top)?)
    }

    /// A free edit (including a screw channel) can change the outer vertex offset.
    pub fn update_edited_groove(
        &mut self,
        editor: &CrownEditor,
        width: Option<f64>,
        gingival: f64,
        top: f64,
    ) -> Result<String, JsValue> {
        self.commit_groove(Some(editor), checked_groove(width, gingival, top)?)
    }
}

impl MarginTracerHandle {
    fn commit_groove(
        &mut self,
        editor: Option<&CrownEditor>,
        groove: Option<[f64; 3]>,
    ) -> Result<String, JsValue> {
        let cache = self
            .crown_cache
            .as_ref()
            .ok_or_else(|| JsValue::from_str("请先生成牙冠，再核查开沟"))?;
        let outer = if let Some(ed) = editor {
            if ed
                .shell
                .as_ref()
                .is_none_or(|s| s.inner.positions != cache.inner.mesh.positions)
                || ed.outer_offset >= ed.mesh.positions.len()
            {
                return Err(JsValue::from_str("当前牙冠与内表面不匹配，未更新开沟参数"));
            }
            &ed.mesh.positions[ed.outer_offset..]
        } else {
            &cache.built.mesh.positions[cache.outer_offset..]
        };
        let report = self.report_with_groove(&cache.inner, outer, groove);
        self.prescription.process.groove = groove;
        Ok(report)
    }

    fn report_with_groove(
        &self,
        inner: &InnerSurface,
        outer: &[DVec3],
        groove: Option<[f64; 3]>,
    ) -> String {
        let rx = &self.prescription;
        let process = match rx.process.bur {
            Some(r) => format!(
                "切削 · 球头半径 {r:.2} mm，内面补偿 {} 个顶点，最大轴向抬升 {:.3} mm，补偿点到原内面最大最近距离 {:.3} mm。请复核间隙和刀具可达性。",
                rx.relief.count, rx.relief.axial, rx.relief.distance
            ),
            None => "打印 · 未施加车针补偿。".into(),
        };
        let block = if !rx.process.block {
            "未填补邻牙倒凹。".to_owned()
        } else if let Some(field) = &rx.shadow {
            let sides = field.sides();
            let source = if rx.local {
                "局部扫描估计"
            } else {
                "分片扫描"
            };
            let outcome = match rx.shadow_gap {
                Some(d) if d < -0.0005 => format!("沿就位道仍超出目标 {:.3} mm，请复核。", -d),
                Some(d) if d.is_finite() => "已约束邻牙倒凹。".into(),
                Some(_) => "邻牙投影未覆盖冠面，请复核。".into(),
                None => "未完成倒凹适配，请复核。".into(),
            };
            format!("邻牙倒凹 · {source} {sides} 侧。{outcome}")
        } else {
            "缺少可用邻面，未填补邻牙倒凹，请复核。".into()
        };
        let groove = groove_check(&self.bvh, &self.mesh, inner, outer, groove);
        format!("{process}\n{block}\n{groove}")
    }
}

impl Prescription {
    pub(super) fn adapt(
        &self,
        crown: &mut Crown,
        inner: &InnerSurface,
        params: &BuildParams,
        settings: &dentcraft_design::AdaptParams,
        shadow_only: bool,
    ) -> Result<(dentcraft_design::AdaptReport, Option<f64>), DesignError> {
        let scan = |i: usize| {
            if shadow_only {
                None
            } else {
                self.scans[i].as_ref()
            }
        };
        let query = self
            .shadow
            .as_ref()
            .map(|field| move |p| field.clearance(p, settings.proximal_contact));
        dentcraft_design::contacts::adapt_with_clearance(
            crown,
            inner,
            params,
            settings,
            scan(0),
            scan(1),
            scan(2),
            query
                .as_ref()
                .map(|f| f as &dentcraft_design::contacts::Clearance<'_>),
        )
    }
}

fn cut_height(h: f64, radial: f64, groove: Option<[f64; 3]>) -> f64 {
    if let Some([width, gingival, top]) = groove
        && radial > 0.
        && radial <= width
        && (-gingival..=top).contains(&h)
    {
        -gingival
    } else {
        h
    }
}

// Project the actual outer collar onto the scanned die. Subtract the groove
// from its visible height field, never from the crown or the original scan.
// A scan ending at the margin offers no evidence of a clear seating space.
fn groove_check(
    bvh: &Bvh,
    mesh: &TriMesh,
    inner: &InnerSurface,
    outer: &[DVec3],
    groove: Option<[f64; 3]>,
) -> String {
    let z = inner.axis;
    let rim: Vec<_> = inner
        .boundary
        .iter()
        .map(|&v| inner.mesh.positions[v as usize])
        .collect();
    let center = rim.iter().copied().sum::<DVec3>() / rim.len() as f64;
    let lateral = |p: DVec3| p - z * p.dot(z);
    let max_height = mesh
        .positions
        .iter()
        .map(|p| (*p - center).dot(z))
        .fold(0., f64::max)
        + 1.;
    let high = groove.map_or(1., |g| g[2].max(1.));
    let ceiling = rim.iter().map(|p| (*p - center).dot(z)).fold(0., f64::max) + high;
    let mut before = f64::INFINITY;
    let mut after = f64::INFINITY;
    let mut count = 0;
    let mut relieved = 0;
    for &p in outer {
        let height = (p - center).dot(z);
        if height > ceiling {
            continue;
        }
        let mut nearest = DVec3::ZERO;
        let mut best = f64::INFINITY;
        for (&a, &b) in rim.iter().zip(rim.iter().cycle().skip(1)) {
            let edge = lateral(b - a);
            let t = (lateral(p - a).dot(edge) / edge.length_squared().max(1e-20)).clamp(0., 1.);
            let foot = a.lerp(b, t);
            let d2 = lateral(p - foot).length_squared();
            if d2 < best {
                best = d2;
                nearest = foot;
            }
        }
        let h = (p - nearest).dot(z);
        if h > high || lateral(p - nearest).dot(nearest - center) <= 0. {
            continue;
        }
        let Some(hit) = bvh.raycast(mesh, p + z * (max_height - height), -z) else {
            continue;
        };
        let original = h + max_height - height - hit.t;
        let cut = cut_height(original, best.sqrt(), groove);
        count += 1;
        relieved += usize::from(cut < original);
        before = before.min(h - original);
        after = after.min(h - cut);
    }
    let label = match groove {
        Some([w, g, t]) => format!("虚拟代型开沟 · 宽 {w:.2}，向龈端 {g:.2}，向颌面 {t:.2} mm"),
        None => "代型不开沟".to_owned(),
    };
    if count == 0 {
        return format!("{label}。边缘外侧缺少扫描，无法核查。");
    }
    let warn = if after < 0. {
        "存在干涉，请复核。"
    } else {
        ""
    };
    format!(
        "{label}。冠颈部采样 {count} 点，沟内让位 {relieved} 点，最小轴向净距 {before:.3} → {after:.3} mm。{warn}"
    )
}

#[derive(Default)]
pub(super) struct Relief {
    count: usize,
    axial: f64,
    distance: f64,
}

impl Relief {
    // On a steep wall the axial lift can be much larger than the change
    // in the actual fit. Report both quantities, keeping their meanings separate.
    pub(super) fn measure(inner: &InnerSurface, lifts: &[f64]) -> Self {
        let bvh = Bvh::build(&inner.mesh);
        let mut result = Self::default();
        for (&p, &lift) in inner.mesh.positions.iter().zip(lifts) {
            if lift <= 0. {
                continue;
            }
            result.count += 1;
            result.axial = result.axial.max(lift);
            if lift > result.distance
                && let Some(hit) = bvh.closest_point(&inner.mesh, p + inner.axis * lift)
            {
                result.distance = result.distance.max(hit.distance);
            }
        }
        result
    }
}

/// Approximate a ball-end tool by the union of balls tangent to the *original*
/// lining on its die side. A plane is unchanged. Never cascade one ball's lift
/// into the next. Keep the seal fixed and taper at its edge before rechecking
/// the whole surface with DentCraft's original clearance and mesh predicates.
pub(super) fn ball_relief(
    inner: &InnerSurface,
    distances: &[f64],
    seal: f64,
    radius: f64,
) -> Result<Vec<f64>, DesignError> {
    let z = inner.axis;
    let x = z.any_orthonormal_vector();
    let y = z.cross(x);
    let origin = inner.mesh.positions[inner.boundary[0] as usize];
    let cell = |p: DVec3| {
        let q = (p - origin) / radius;
        (q.dot(x).floor() as i32, q.dot(y).floor() as i32)
    };
    let mut balls = BTreeMap::<_, Vec<DVec3>>::new();
    for (i, n) in inner.mesh.vertex_normals().into_iter().enumerate() {
        if distances[i] <= seal || n.dot(z) >= 0. {
            continue;
        }
        let center = inner.mesh.positions[i] + n * radius;
        balls.entry(cell(center)).or_default().push(center);
    }
    let mut lifts = vec![0.; distances.len()];
    let mut budget = 120_000_000usize;
    for (i, &p) in inner.mesh.positions.iter().enumerate() {
        if i < inner.boundary.len() || distances[i] <= seal {
            continue;
        }
        let (u, v) = cell(p);
        let mut lift: f64 = 0.;
        for a in u - 1..=u + 1 {
            for b in v - 1..=v + 1 {
                let Some(bucket) = balls.get(&(a, b)) else {
                    continue;
                };
                budget = budget
                    .checked_sub(bucket.len())
                    .ok_or(DesignError::RefinementLimit)?;
                for &center in bucket {
                    let delta = center - p;
                    let h = delta.dot(z);
                    let d2 = (delta - z * h).length_squared();
                    if d2 < radius * radius {
                        lift = lift.max(h + (radius * radius - d2).sqrt());
                    }
                }
            }
        }
        let t = ((distances[i] - seal) / radius).clamp(0., 1.);
        if lift > 1e-8 {
            lifts[i] = lift * t * t * (3. - 2. * t);
        }
    }
    Ok(lifts)
}

// Project the most prominent neighbour samples down the seating axis. Each
// strip stores the first lateral obstruction and the axial level it starts at.
// Empty strips are not bridged. A partial scan must not invent a missing side.
const STEP: f64 = 0.1;
const HALF: usize = 160;
type Strip = Option<(f64, f64)>;
pub(super) struct Shadow {
    origin: DVec3,
    x: DVec3,
    y: DVec3,
    z: DVec3,
    columns: [Vec<Strip>; 2],
}

impl Shadow {
    pub(super) fn from_scan(rx: &Prescription, inner: &InnerSurface, fdi: Fdi) -> Option<Self> {
        if !rx.process.block {
            return None;
        }
        let x = rx.template_x(fdi, inner)?.try_normalize()?;
        let z = inner.axis;
        let origin = inner
            .boundary
            .iter()
            .map(|&v| inner.mesh.positions[v as usize])
            .sum::<DVec3>()
            / inner.boundary.len() as f64;
        let mut result = Self {
            origin,
            x,
            y: z.cross(x),
            z,
            columns: std::array::from_fn(|_| vec![None; HALF * 2]),
        };
        let rim = inner
            .boundary
            .iter()
            .map(|&v| inner.mesh.positions[v as usize]);
        let low = rim
            .clone()
            .map(|p| (p - origin).dot(z))
            .fold(f64::INFINITY, f64::min);
        let sign = if matches!(fdi.quadrant(), 2 | 4) {
            -1.
        } else {
            1.
        };
        if rx.local {
            for &p in &rx.shoulder {
                result.add(p, low, None);
            }
        } else {
            for (slot, scan) in rx.scans[..2].iter().enumerate() {
                let Some(mesh) = scan else { continue };
                let side = if slot == 0 { sign } else { -sign };
                for &p in &mesh.positions {
                    result.add(p, low, Some(side));
                }
            }
        }
        (result.sides() > 0).then_some(result)
    }

    fn sides(&self) -> usize {
        self.columns
            .iter()
            .filter(|s| s.windows(2).any(|w| w[0].is_some() && w[1].is_some()))
            .count()
    }

    fn add(&mut self, p: DVec3, low: f64, expected: Option<f64>) {
        let q = p - self.origin;
        let a = q.dot(self.x);
        let h = q.dot(self.z);
        if h <= low || expected.is_some_and(|side| a * side <= 0.) {
            return;
        }
        let j = ((q.dot(self.y) / STEP).round() as isize + HALF as isize) as usize;
        let Some(bin) = self.columns[usize::from(a > 0.)].get_mut(j) else {
            return;
        };
        if bin.is_none_or(|(d, height)| a.abs() < d || (a.abs() == d && h > height)) {
            *bin = Some((a.abs(), h));
        }
    }

    pub(super) fn clearance(&self, p: DVec3, target: f64) -> (f64, DVec3) {
        let q = p - self.origin;
        let a = q.dot(self.x);
        let j = q.dot(self.y) / STEP + HALF as f64;
        let side = &self.columns[usize::from(a > 0.)];
        let outside = (f64::INFINITY, DVec3::ZERO);
        if !(0.0..(side.len() - 1) as f64).contains(&j) {
            return outside;
        }
        let (Some((d0, h0)), Some((d1, h1))) = (side[j as usize], side[j as usize + 1]) else {
            return outside;
        };
        if q.dot(self.z) > h0 + j.fract() * (h1 - h0) {
            return outside;
        }
        (
            d0 + j.fract() * (d1 - d0) - a.abs() - target,
            -self.x * a.signum(),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn virtual_groove_clears_a_scanned_shoulder_without_editing_the_crown() {
        let square = |r: f64, h: f64| {
            TriMesh::new(
                vec![
                    DVec3::new(-r, -r, h),
                    DVec3::new(r, -r, h),
                    DVec3::new(r, r, h),
                    DVec3::new(-r, r, h),
                ],
                vec![[0, 1, 2], [0, 2, 3]],
            )
        };
        let inner = InnerSurface {
            mesh: square(1., 0.),
            boundary: vec![0, 1, 2, 3],
            target_gaps: vec![0.; 4],
            axis: DVec3::Z,
        };
        let scan = square(2., 0.15);
        let bvh = Bvh::build(&scan);
        let mut crown = inner.mesh.clone();
        crown.positions.push(DVec3::new(1.3, 0., 0.05));
        let check = |g| {
            groove_check(
                &bvh,
                &scan,
                &inner,
                &crown.positions[inner.mesh.positions.len()..],
                g,
            )
        };
        assert!(check(None).contains("存在干涉"));
        assert!(check(Some([0.2, 0.5, 0.5])).contains("存在干涉"));
        assert!(check(Some([0.5, 0.5, 0.1])).contains("存在干涉"));
        assert!(check(Some([0.5, 0.5, 0.5])).contains("-0.100 → 0.550"));
    }

    #[test]
    fn seating_constraint_reduces_a_real_overlap_and_preserves_the_lining() {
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
        let edge = |c: &Crown| c.mesh.positions.iter().map(|p| p.x).fold(0., f64::max);
        let original = edge(&crown);
        let shadow = Shadow {
            origin: DVec3::ZERO,
            x: DVec3::X,
            y: DVec3::Y,
            z: DVec3::Z,
            columns: [
                vec![None; 2 * HALF],
                vec![Some((original - 0.04, 10.)); 2 * HALF],
            ],
        };
        let rx = Prescription {
            shadow: Some(shadow),
            ..Default::default()
        };
        let settings = dentcraft_design::AdaptParams {
            proximal_contact: 0.,
            ..Default::default()
        };
        let (_, residual) = rx
            .adapt(&mut crown, &inner, &params, &settings, true)
            .unwrap();
        assert!(
            edge(&crown) < original - 0.001,
            "edge {original}, residual {residual:?}"
        );
        assert!(crown.mesh.is_closed());
        assert_eq!(
            &crown.mesh.positions[..inner.mesh.positions.len()],
            &inner.mesh.positions
        );
    }

    #[test]
    fn groove_only_removes_visible_material_inside_the_three_bounds() {
        let groove = Some([0.5, 0.4, 0.2]);
        assert_eq!(cut_height(0.1, 0.5, groove), -0.4);
        assert_eq!(cut_height(-0.2, 0.2, groove), -0.4);
        assert_eq!(cut_height(0.21, 0.2, groove), 0.21);
        assert_eq!(cut_height(-0.41, 0.2, groove), -0.41);
        assert_eq!(cut_height(0.1, 0.51, groove), 0.1);
        assert_eq!(cut_height(0.1, 0., groove), 0.1);
        assert_eq!(cut_height(0.1, 0.2, None), 0.1);
    }

    #[test]
    fn proximal_shadow_follows_the_insertion_frame_and_preserves_missing_data() {
        let mut field = Shadow {
            origin: DVec3::new(1., 2., 3.),
            x: DVec3::Y,
            y: DVec3::Z,
            z: DVec3::X,
            columns: std::array::from_fn(|_| vec![None; HALF * 2]),
        };
        let p = |a: f64, b: f64, h: f64| DVec3::new(1. + h, 2. + a, 3. + b);
        for b in [0., STEP] {
            field.add(p(5., b, 1.), 0., Some(1.));
            field.add(p(4., b, 2.), 0., Some(1.));
        }
        let (gap, dir) = field.clearance(p(4.1, 0.05, 1.), -0.04);
        assert!((gap + 0.06).abs() < 1e-10);
        assert_eq!(dir, -DVec3::Y);
        for q in [p(-4., 0.05, 1.), p(4.1, 0.05, 2.1), p(4.1, 2., 1.)] {
            assert!(field.clearance(q, 0.).0.is_infinite());
        }
    }

    #[test]
    fn ball_envelope_is_zero_on_a_plane_and_preserves_the_seal() {
        let mut inner = InnerSurface {
            mesh: TriMesh::new(
                vec![
                    DVec3::new(-1., -1., 0.),
                    DVec3::new(-1., 1., 0.),
                    DVec3::new(1., 1., 0.),
                    DVec3::new(1., -1., 0.),
                    DVec3::ZERO,
                    DVec3::new(0.1, 0., 0.),
                ],
                vec![
                    [0, 1, 4],
                    [1, 2, 4],
                    [2, 5, 4],
                    [2, 3, 5],
                    [3, 4, 5],
                    [3, 0, 4],
                ],
            ),
            boundary: vec![0, 1, 2, 3],
            target_gaps: vec![0.; 6],
            axis: DVec3::Z,
        };
        let distances = [0., 0., 0., 0., 1., 0.9];
        assert_eq!(
            ball_relief(&inner, &distances, 0., 0.5).unwrap(),
            vec![0.; 6]
        );
        inner.mesh.positions[4].z = 0.08;
        let lifts = ball_relief(&inner, &distances, 0., 0.5).unwrap();
        assert!(lifts[5] > 0.);
        assert_eq!(&lifts[..4], &[0.; 4]);
        assert_eq!(ball_relief(&inner, &distances, 0.95, 0.5).unwrap()[5], 0.);
    }
}
