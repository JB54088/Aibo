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
            &cache.built.mesh,
            cache.outer_offset,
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
        let (mesh, offset) = if let Some(ed) = editor {
            if ed
                .shell
                .as_ref()
                .is_none_or(|s| s.inner.positions != cache.inner.mesh.positions)
                || ed.outer_offset >= ed.mesh.positions.len()
            {
                return Err(JsValue::from_str("当前牙冠与内表面不匹配，未更新开沟参数"));
            }
            (&ed.mesh, ed.outer_offset)
        } else {
            (&cache.built.mesh, cache.outer_offset)
        };
        let report = self.report_with_groove(&cache.inner, mesh, offset, groove);
        self.prescription.process.groove = groove;
        Ok(report)
    }

    fn report_with_groove(
        &self,
        inner: &InnerSurface,
        mesh: &TriMesh,
        offset: usize,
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
        let block = rx.shadow_report(mesh, offset);
        let groove = groove_check(
            &self.bvh,
            &self.mesh,
            inner,
            &mesh.positions[offset..],
            groove,
        );
        format!("{process}\n{block}\n{groove}")
    }
}

#[wasm_bindgen]
impl CrownEditor {
    /// Current crown, including free edits. The first two entries are the
    /// residuals on either side of template X, not mesial/distal FDI labels.
    /// Followed by coverage flags, the worst sampled XYZ point, minimum on
    /// the cervical seam, then one signed residual per outer vertex.
    /// Empty means disabled, NaN means unmeasured.
    pub fn current_shadow(&self, tracer: &MarginTracerHandle) -> Vec<f64> {
        let rx = &tracer.prescription;
        if !rx.process.block {
            return vec![];
        }
        let covered = self.shell.as_ref().is_some_and(|s| {
            tracer.crown_cache.as_ref().is_some_and(|c| {
                s.inner.positions == c.inner.mesh.positions
                    && self.outer_offset < self.mesh.vertex_count()
            })
        });
        let mut worst = (f64::INFINITY, DVec3::NAN);
        let offset = self.outer_offset;
        let mut values = vec![f64::NAN; 8 + self.mesh.vertex_count() - offset];
        let sides = if covered {
            rx.visit_shadow(&self.mesh, offset, |id, p, d| {
                if d < worst.0 {
                    worst = (d, p);
                }
                if let Some(index) = id {
                    values[8 + index - offset] = d;
                }
            })
        } else {
            [None; 2]
        };
        let rim = self
            .mesh
            .triangles
            .iter()
            .filter(|t| t.iter().any(|&id| (id as usize) < offset))
            .flatten()
            .filter_map(|&id| (id as usize).checked_sub(offset))
            .map(|i| values[8 + i])
            .filter(|d| d.is_finite())
            .reduce(f64::min);
        let interrupted = rx
            .shadow
            .as_ref()
            .is_some_and(|f| f.sides.iter().any(|s| s.interrupted));
        values[..8].copy_from_slice(&[
            sides[0].unwrap_or(f64::NAN),
            sides[1].unwrap_or(f64::NAN),
            f64::from(interrupted),
            f64::from(rx.local),
            worst.1.x,
            worst.1.y,
            worst.1.z,
            rim.unwrap_or(f64::NAN),
        ]);
        values
    }
}

impl Prescription {
    /// Minimum signed residual relative to the prescribed proximal contact on
    /// each half of template X. None means no evidence, never a pass.
    pub(super) fn shadow_measurement(&self, mesh: &TriMesh, offset: usize) -> [Option<f64>; 2] {
        self.visit_shadow(mesh, offset, |_, _, _| {})
    }

    fn visit_shadow(
        &self,
        mesh: &TriMesh,
        offset: usize,
        visit: impl FnMut(Option<usize>, DVec3, f64),
    ) -> [Option<f64>; 2] {
        let Some(field) = &self.shadow else {
            return [None; 2];
        };
        field.visit(mesh, offset, self.contacts.proximal_contact, visit)
    }
}

impl Shadow {
    pub(super) fn visit(
        &self,
        mesh: &TriMesh,
        offset: usize,
        target: f64,
        mut visit: impl FnMut(Option<usize>, DVec3, f64),
    ) -> [Option<f64>; 2] {
        let mut result = [None; 2];
        let mut measure = |id, p| {
            let (gap, _) = self.clearance(p, target);
            if gap.is_finite() {
                visit(id, p, gap);
                let side = self.side(p);
                result[side] = Some(gap.min(result[side].unwrap_or(f64::INFINITY)));
            }
        };
        for (i, &p) in mesh.positions.iter().enumerate().skip(offset) {
            measure(Some(i), p);
        }
        for tri in &mesh.triangles {
            if tri.iter().any(|&v| (v as usize) < offset) {
                continue;
            }
            let p = tri.map(|v| mesh.positions[v as usize]);
            for w in dentcraft_design::crown::face_samples(p) {
                if !w.contains(&1.) {
                    measure(None, p[0] * w[0] + p[1] * w[1] + p[2] * w[2]);
                }
            }
        }
        result
    }
}

impl Prescription {
    fn shadow_report(&self, mesh: &TriMesh, offset: usize) -> String {
        if !self.process.block {
            "未填补邻牙倒凹。".to_owned()
        } else if let Some(field) = &self.shadow {
            let measurements = self.shadow_measurement(mesh, offset);
            let sides = measurements.iter().flatten().count();
            let source = if self.local {
                "局部扫描估计"
            } else {
                "分片扫描"
            };
            let outcome = match measurements.into_iter().flatten().reduce(f64::min) {
                Some(d) if d < -0.0005 => format!("沿就位道仍超出目标 {:.3} mm，请复核。", -d),
                Some(d) => format!(
                    "已覆盖区域沿就位道最小净余量 {:.3} mm。",
                    if d.abs() < 0.0005 { 0. } else { d }
                ),
                None => "邻牙投影未覆盖冠面，请复核。".into(),
            };
            let warning = if sides == 1 {
                "仅有单侧覆盖，另一侧未核查，请复核。"
            } else if sides == 2 && field.sides.iter().any(|s| s.interrupted) {
                "邻面扫描不连续，缺口区域未核查，请复核。"
            } else {
                ""
            };
            format!("邻牙倒凹 · {source} {sides} 侧。{outcome}{warning}")
        } else {
            "缺少可用邻面，未填补邻牙倒凹，请复核。".into()
        }
    }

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
        let (report, gap) = dentcraft_design::contacts::adapt_with_clearance(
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
        )?;
        Ok((report, gap.filter(|v| v.is_finite())))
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

#[derive(Default, Clone)]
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

// Work in a right-handed insertion frame. Strips are an acceleration index
// only. A query intersects the actual triangles at its exact lateral position,
// so even a small gap between neighbouring patches stays unobserved.
const STEP: f64 = 0.1;
const HALF: usize = 160;
const BATCH: usize = 16;

fn strip(y: f64) -> usize {
    (y / STEP + HALF as f64).floor() as usize
}

#[derive(Default, Clone)]
struct Column {
    ids: Vec<u32>,
    tops: Vec<f64>,
}

#[derive(Clone)]
struct Facet {
    p: [DVec3; 3],
    nearest: f64,
    top: f64,
}

impl Facet {
    // Smallest |x| in the triangle with y fixed and z >= height. After
    // intersecting with the y-plane only a single segment needs clipping.
    fn limit(&self, y: f64, height: f64) -> (f64, f64) {
        let [a, b, c] = self.p;
        if y < a.y || y > c.y || height > self.top {
            return (f64::INFINITY, height);
        }
        let clip = |u: DVec3, v: DVec3| {
            let (u, v) = if u.x <= v.x { (u, v) } else { (v, u) };
            if u.z >= height {
                (u.x, u.z)
            } else if v.z < height {
                (f64::INFINITY, height)
            } else {
                (u.x + (v.x - u.x) * ((height - u.z) / (v.z - u.z)), height)
            }
        };
        if a.y == c.y {
            return [clip(a, b), clip(b, c), clip(c, a)]
                .into_iter()
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .unwrap();
        }
        let cut = |u: DVec3, v: DVec3| u.lerp(v, (y - u.y) / (v.y - u.y));
        let other = if y == b.y {
            b
        } else if y < b.y {
            cut(a, b)
        } else {
            cut(b, c)
        };
        clip(cut(a, c), other)
    }
}

#[derive(Default, Clone)]
struct Flank {
    faces: Vec<Facet>,
    columns: Vec<Column>,
    interrupted: bool,
    surface: TriMesh,
    bvh: Bvh,
}

impl Flank {
    fn index(&mut self) {
        if self.faces.is_empty() {
            return;
        }
        self.faces
            .sort_unstable_by(|a, b| a.p[0].y.total_cmp(&b.p[0].y));
        let mut end = self.faces[0].p[0].y;
        for face in &self.faces {
            self.interrupted |= face.p[0].y > end;
            end = end.max(face.p[2].y);
        }
        self.faces
            .sort_unstable_by(|a, b| a.nearest.total_cmp(&b.nearest));
        self.columns.resize_with(2 * HALF, Column::default);
        for (i, face) in self.faces.iter().enumerate() {
            let start = self.surface.vertex_count() as u32;
            self.surface.positions.extend(face.p);
            self.surface.triangles.push([start, start + 1, start + 2]);
            for j in strip(face.p[0].y)..=strip(face.p[2].y).min(2 * HALF - 1) {
                let col = &mut self.columns[j];
                if col.ids.len().is_multiple_of(BATCH) {
                    col.tops.push(face.top);
                } else if let Some(top) = col.tops.last_mut() {
                    *top = top.max(face.top);
                }
                col.ids.push(i as u32);
            }
        }
        self.bvh = Bvh::build(&self.surface);
    }

    fn limit(&self, y: f64, height: f64) -> (f64, f64) {
        let Some(col) = self.columns.get(strip(y)) else {
            return (f64::INFINITY, height);
        };
        let mut best = (f64::INFINITY, height);
        for (ids, &top) in col.ids.chunks(BATCH).zip(&col.tops) {
            if height > top {
                continue;
            }
            for &i in ids {
                let face = &self.faces[i as usize];
                if face.nearest >= best.0 {
                    return best;
                }
                let candidate = face.limit(y, height);
                if candidate.0 < best.0 {
                    best = candidate;
                }
            }
        }
        best
    }
}

#[derive(Clone)]
pub(super) struct Shadow {
    origin: DVec3,
    x: DVec3,
    y: DVec3,
    z: DVec3,
    low: f64,
    sides: [Flank; 2],
}

impl Shadow {
    pub(super) fn orientation(&self) -> (DVec3, DVec3, DVec3) {
        (self.x, self.y, self.z)
    }

    /// Reproject the exact accepted neighbour triangles. Never segment again
    /// during ranking: dropping a neighbour is not a clearance improvement.
    pub(super) fn reproject(&self, axis: DVec3, margin: &[DVec3]) -> Option<Self> {
        let z = axis.try_normalize()?;
        let y = z.cross(self.x).try_normalize()?;
        let x = y.cross(z);
        let low = margin
            .iter()
            .map(|p| (*p - self.origin).dot(z))
            .reduce(f64::min)?;
        let mut out = Self {
            origin: self.origin,
            x,
            y,
            z,
            low,
            sides: Default::default(),
        };
        for (i, src) in self.sides.iter().enumerate() {
            let sign = if i == 1 { 1. } else { -1. };
            let dst = &mut out.sides[i];
            dst.faces.reserve(src.faces.len());
            for f in &src.faces {
                let mut p = f.p.map(|v| {
                    let world = self.x * (sign * v.x) + self.y * v.y + self.z * v.z;
                    DVec3::new(sign * world.dot(x), world.dot(y), world.dot(z))
                });
                if p.iter().any(|v| !v.is_finite() || v.x <= 0.) {
                    return None;
                }
                p.sort_unstable_by(|a, b| a.y.total_cmp(&b.y));
                dst.faces.push(Facet {
                    nearest: p[0].x.min(p[1].x).min(p[2].x),
                    top: p[0].z.max(p[1].z).max(p[2].z),
                    p,
                });
            }
            dst.index();
        }
        Some(out)
    }

    pub(super) fn side(&self, p: DVec3) -> usize {
        usize::from((p - self.origin).dot(self.x) > 0.)
    }

    pub(super) fn from_scan(
        rx: &Prescription,
        inner: &InnerSurface,
        fdi: Fdi,
        patch: &TriMesh,
    ) -> Option<Self> {
        if !rx.process.block || inner.boundary.is_empty() {
            return None;
        }
        let z = inner.axis.try_normalize()?;
        let y = z.cross(rx.template_x(fdi, inner)?).try_normalize()?;
        let x = y.cross(z);
        let rim = inner
            .boundary
            .iter()
            .map(|&v| inner.mesh.positions[v as usize]);
        let origin = rim.clone().sum::<DVec3>() / inner.boundary.len() as f64;
        let low = rim
            .map(|p| (p - origin).dot(z))
            .fold(f64::INFINITY, f64::min);
        let mut result = Self {
            origin,
            x,
            y,
            z,
            low,
            sides: Default::default(),
        };
        if rx.local {
            // The shoulder filter returns actual patch vertices. Only reuse
            // faces whose three corners passed it. Do not connect the sample
            // cloud across the stump, a hole or a rejected gingival region.
            let key = |p: &DVec3| p.to_array().map(f64::to_bits);
            let shoulder: std::collections::HashSet<_> = rx.shoulder.iter().map(key).collect();
            result.add_mesh(patch, None, |p| shoulder.contains(&key(p)));
        } else {
            let mesial_positive = !matches!(fdi.quadrant(), 2 | 4);
            for (slot, scan) in rx.scans[..2].iter().enumerate() {
                let Some(mesh) = scan else { continue };
                let Some(bounds) = mesh.bounds() else {
                    continue;
                };
                let center = (bounds.min + bounds.max) * 0.5 - origin;
                let side = if slot == 0 {
                    mesial_positive
                } else {
                    !mesial_positive
                };
                let span = (center - z * center.dot(z)).length();
                if (2.0..=18.0).contains(&span) && (center.dot(x) > 0.) == side {
                    result.add_mesh(mesh, Some(side), |_| true);
                }
            }
        }
        for side in &mut result.sides {
            side.index();
        }
        result
            .sides
            .iter()
            .any(|s| !s.faces.is_empty())
            .then_some(result)
    }

    fn add_mesh(&mut self, mesh: &TriMesh, expected: Option<bool>, keep: impl Fn(&DVec3) -> bool) {
        let coords: Vec<_> = mesh
            .positions
            .iter()
            .map(|p| {
                if !keep(p) {
                    return DVec3::NAN;
                }
                let q = *p - self.origin;
                DVec3::new(q.dot(self.x), q.dot(self.y), q.dot(self.z))
            })
            .collect();
        let mut filtered = TriMesh::default();
        for &tri in &mesh.triangles {
            let p = tri.map(|i| coords[i as usize]);
            let side = p[0].x > 0.;
            if expected.is_some_and(|s| s != side)
                || p.iter()
                    .any(|v| !v.is_finite() || v.x == 0. || (v.x > 0.) != side)
                || p.iter().all(|v| v.z <= self.low)
                || (p[1] - p[0]).cross(p[2] - p[0]).length_squared() <= 1e-24
            {
                continue;
            }
            filtered.triangles.push(tri);
        }
        filtered.positions = coords;
        // An isolated scan triangle has no edge support. It must not carve
        // a groove into an otherwise valid crown.
        for group in filtered.connected_components() {
            if group.len() < 2 {
                continue;
            }
            for i in group {
                let mut p = filtered.triangle(i as usize);
                let side = usize::from(p[0].x > 0.);
                for v in &mut p {
                    v.x = v.x.abs();
                }
                p.sort_unstable_by(|a, b| a.y.total_cmp(&b.y));
                self.sides[side].faces.push(Facet {
                    nearest: p[0].x.min(p[1].x).min(p[2].x),
                    top: p[0].z.max(p[1].z).max(p[2].z),
                    p,
                });
            }
        }
    }

    pub(super) fn clearance(&self, p: DVec3, target: f64) -> (f64, DVec3) {
        let q = p - self.origin;
        let a = q.dot(self.x);
        let y = q.dot(self.y);
        let side = &self.sides[usize::from(a > 0.)];
        let (limit, level) = side.limit(y, self.low.max(q.dot(self.z)));
        if !limit.is_finite() {
            return (f64::INFINITY, DVec3::ZERO);
        }
        // The projected X separation determines which side of the insertion
        // envelope we are on, not the material penetration on an oblique flank.
        // Use the true closest point at the limiting height (the seated point
        // itself on a receding flank, the overhang level below an undercut).
        let horizontal = limit - a.abs();
        let probe = DVec3::new(a.abs(), y, level);
        let direction = -self.x * a.signum();
        if (horizontal < 0. || target > 0.)
            && let Some(hit) = side.bvh.closest_point(&side.surface, probe)
        {
            let sign = horizontal.signum();
            let normal = (probe - hit.point).normalize_or_zero() * sign;
            let gradient = self.x * (a.signum() * normal.x) + self.y * normal.y + self.z * normal.z;
            return (
                sign * hit.distance - target,
                if gradient.dot(direction) > 0. {
                    gradient
                } else {
                    direction
                },
            );
        }
        (horizontal - target, direction)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wall(x: f64, y_min: f64, y_max: f64, z_top: f64) -> TriMesh {
        TriMesh::new(
            vec![
                DVec3::new(x, y_min, 0.),
                DVec3::new(x, y_max, 0.),
                DVec3::new(x, y_max, z_top),
                DVec3::new(x, y_min, z_top),
            ],
            vec![[0, 1, 2], [0, 2, 3]],
        )
    }

    fn inner_frame() -> InnerSurface {
        InnerSurface {
            mesh: TriMesh::new(
                vec![
                    DVec3::new(-2., -2., 0.),
                    DVec3::new(2., -2., 0.),
                    DVec3::new(2., 2., 0.),
                    DVec3::new(-2., 2., 0.),
                ],
                vec![[0, 1, 2], [0, 2, 3]],
            ),
            boundary: vec![0, 1, 2, 3],
            target_gaps: vec![0.; 4],
            axis: DVec3::Z,
        }
    }

    fn with_shadow(scan: TriMesh) -> Prescription {
        let mut rx = Prescription::default();
        rx.process.block = true;
        rx.scans[0] = Some(scan);
        rx.contacts.proximal_contact = 0.;
        rx.shadow = Shadow::from_scan(
            &rx,
            &inner_frame(),
            Fdi::new(16).unwrap(),
            &TriMesh::default(),
        );
        rx
    }

    fn append(dst: &mut TriMesh, patch: TriMesh) {
        let base = dst.vertex_count() as u32;
        dst.positions.extend(patch.positions);
        dst.triangles
            .extend(patch.triangles.into_iter().map(|t| t.map(|i| base + i)));
    }

    #[test]
    fn survey_reprojection_keeps_the_same_obstacle_and_missing_side() {
        let rx = with_shadow(wall(4., -2., 2., 3.));
        let field = rx.shadow.as_ref().unwrap();
        let p = DVec3::new(3.8, 0., 0.25);
        let margin = inner_frame().mesh.positions;
        let baseline = field.clearance(p, 0.).0;
        let same = field.reproject(DVec3::Z, &margin).unwrap();
        assert!((same.clearance(p, 0.).0 - baseline).abs() < 1e-12);
        let tilted = field.reproject(DVec3::new(0.12, 0., 1.), &margin).unwrap();
        assert!(tilted.clearance(p, 0.).0 < 0.);
        assert_eq!(tilted.sides[1].faces.len(), field.sides[1].faces.len());
        assert!(tilted.clearance(-p, 0.).0.is_infinite());
        assert!(field.reproject(DVec3::ZERO, &margin).is_none());
        assert_eq!(field.clearance(p, 0.).0, baseline);
    }

    #[test]
    fn shadow_tests_all_higher_obstructions_at_the_exact_height() {
        let mut scan = wall(4., -1., 1., 2.);
        let mut slope = wall(4.4, -1., 1., 4.);
        for p in &mut slope.positions {
            p.x += 0.2 * p.z;
        }
        append(&mut scan, slope);
        let rx = with_shadow(scan);
        let field = rx.shadow.as_ref().unwrap();
        let gap = |z| field.clearance(DVec3::new(4.1, 0.03, z), 0.05).0;
        assert!((gap(1.) + 0.15).abs() < 1e-12);
        assert!((gap(3.) - (0.9 / 1.04_f64.sqrt() - 0.05)).abs() < 1e-12);
        assert!(gap(4.01).is_infinite());
    }

    #[test]
    fn oblique_flank_uses_true_normal_target_instead_of_horizontal_penetration() {
        let mut scan = wall(4., -2., 2., 4.);
        for p in &mut scan.positions {
            p.x += 0.6 * p.z;
        }
        let rx = with_shadow(scan);
        let field = rx.shadow.as_ref().unwrap();
        let p = DVec3::new(5.2 + 0.04 * 1.36_f64.sqrt(), 0.35, 2.);
        let (gap, direction) = field.clearance(p, -0.04);
        assert!(gap.abs() < 1e-12, "{gap}");
        assert!(direction.distance(DVec3::new(-1., 0., 0.6).normalize()) < 1e-12);
    }

    #[test]
    fn mirrored_quadrants_preserve_each_flank_and_report_missing_intervals() {
        let mut mesial = wall(4., -1., -0.05, 4.);
        append(&mut mesial, wall(4., 0.05, 1., 4.));
        let mut rx = with_shadow(mesial);
        rx.scans[1] = Some(wall(-5., -1., 1., 4.));
        let crown = TriMesh::new(
            vec![DVec3::new(4.05, 0.2, 1.), DVec3::new(-4.9, 0.5, 1.)],
            vec![],
        );
        for tooth in [16, 26, 36, 46] {
            rx.shadow = Shadow::from_scan(
                &rx,
                &inner_frame(),
                Fdi::new(tooth).unwrap(),
                &TriMesh::default(),
            );
            let mut values = rx.shadow_measurement(&crown, 0);
            if matches!(tooth, 26 | 46) {
                values.reverse();
            }
            assert!((values[0].unwrap() - 0.1).abs() < 1e-12);
            assert!((values[1].unwrap() + 0.05).abs() < 1e-12);
            assert!(rx.shadow_report(&crown, 0).contains("缺口区域未核查"));
        }
    }

    #[test]
    fn shadow_preserves_sub_strip_holes_and_ignores_unsupported_triangles() {
        let mut scan = wall(4., -0.4, -0.01, 3.);
        append(&mut scan, wall(4., 0.01, 0.4, 3.));
        let mut noise = wall(2.5, -0.4, 0.4, 3.);
        noise.triangles.truncate(1);
        append(&mut scan, noise);
        let rx = with_shadow(scan);
        let field = rx.shadow.as_ref().unwrap();
        assert!(field.sides[1].interrupted);
        assert!(field.clearance(DVec3::new(4., 0., 1.), 0.).0.is_infinite());
        assert!((field.clearance(DVec3::new(3.9, 0.03, 1.), 0.).0 - 0.1).abs() < 1e-12);
    }

    #[test]
    fn shadow_remeasures_edited_face_interiors_and_warns_when_coverage_is_partial() {
        let mut rx = with_shadow(wall(4., -0.01, 0.01, 3.));
        let mut crown = TriMesh::new(
            vec![
                DVec3::new(5., 0., 1.), // lining
                DVec3::new(3.9, -0.4, 1.),
                DVec3::new(3.9, 0.4, 1.),
                DVec3::new(3.9, 0.4, 2.),
            ],
            vec![[1, 2, 3]],
        );
        assert!(rx.shadow_report(&crown, 1).contains("0.100 mm"));
        rx.shadow_gap = Some(0.1);
        for p in &mut crown.positions[1..] {
            p.x = 4.15;
        }
        let report = rx.shadow_report(&crown, 1);
        assert!(report.contains("超出目标 0.150 mm"), "{report}");
        assert!(report.contains("单侧覆盖"));
        rx.contacts.proximal_contact = -0.04;
        assert!(rx.shadow_report(&crown, 1).contains("超出目标 0.110 mm"));
        for p in &mut crown.positions[1..] {
            p.z += 5.;
        }
        assert!(rx.shadow_report(&crown, 1).contains("未覆盖冠面"));
        rx.shadow = None;
        assert!(rx.shadow_report(&crown, 1).contains("缺少可用邻面"));
    }

    #[test]
    fn local_shadow_requires_filtered_faces_not_just_points() {
        let mut patch = wall(4., -1., 1., 3.);
        append(&mut patch, wall(-4., -1., 1., 3.));
        let mut rx = Prescription::default();
        rx.process.block = true;
        rx.local = true;
        rx.patch_axis = Some(DVec3::new(1., 0., 0.1));
        let fdi = Fdi::new(26).unwrap();
        rx.shoulder.extend_from_slice(&patch.positions[..3]);
        assert!(Shadow::from_scan(&rx, &inner_frame(), fdi, &patch).is_none());
        rx.shoulder.push(patch.positions[3]);
        let field = Shadow::from_scan(&rx, &inner_frame(), fdi, &patch).unwrap();
        assert!(field.clearance(DVec3::new(-4., 0., 1.), 0.).0.is_infinite());
        assert!((field.clearance(DVec3::new(4.1, 0., 1.), 0.).0 + 0.1).abs() < 1e-12);
        rx.process.block = false;
        assert!(Shadow::from_scan(&rx, &inner_frame(), fdi, &patch).is_none());
    }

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
        let rx = with_shadow(wall(original - 0.04, -6., 6., 10.));
        let settings = dentcraft_design::AdaptParams {
            proximal_contact: 0.,
            ..Default::default()
        };
        let free = with_shadow(wall(original + 0.1, -6., 6., 10.));
        let before = crown.mesh.positions.clone();
        let (check, gap) = free
            .adapt(&mut crown, &inner, &params, &settings, true)
            .unwrap();
        assert_eq!(check.moved_area, 0.);
        assert_eq!(crown.mesh.positions, before);
        assert!(gap.is_some_and(|d| d > 0.));
        let invalid_wall = BuildParams::new(2., 2.);
        assert!(matches!(
            rx.adapt(&mut crown, &inner, &invalid_wall, &settings, true),
            Err(DesignError::CrownThickness { .. })
        ));
        assert_eq!(crown.mesh.positions, before);
        let (_, residual) = rx
            .adapt(&mut crown, &inner, &params, &settings, true)
            .unwrap();
        assert_eq!(
            rx.shadow_measurement(&crown.mesh, inner.mesh.vertex_count()),
            [None, residual]
        );
        assert!(crown.report.min_thickness >= params.margin_thickness - 0.001);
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
            low: 0.,
            sides: Default::default(),
        };
        let p = |a: f64, b: f64, h: f64| DVec3::new(1. + h, 2. + a, 3. + b);
        let mut face = wall(4., -1., 1., 2.);
        for v in &mut face.positions {
            *v = p(v.x, v.y, v.z);
        }
        field.add_mesh(&face, Some(true), |_| true);
        field.sides[1].index();
        let (gap, dir) = field.clearance(p(4.1, 0.05, 1.), -0.04);
        assert!((gap + 0.06).abs() < 1e-10);
        assert!(dir.distance(-DVec3::Y) < 1e-12);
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
