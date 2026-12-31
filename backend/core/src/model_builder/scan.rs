use dentcraft_mesh::{TriMesh, fill_holes};
use glam::{DQuat, DVec3};
use std::collections::{BTreeMap, HashMap, HashSet};

// Face parity across each shared edge. Also separates debris without joining
// distinct scans by proximity. No vertex averaging or tolerance welding.
fn orient(m: &mut TriMesh) -> Result<(), String> {
    let n = m.triangles.len();
    let mut edges = HashMap::with_capacity(n * 2);
    let mut adj = vec![[None; 3]; n];
    for (i, t) in m.triangles.iter().enumerate() {
        for k in 0..3 {
            let (a, b) = (t[k], t[(k + 1) % 3]);
            let (j, l, forward) = *edges.entry((a.min(b), a.max(b))).or_insert((i, k, a < b));
            if j != i {
                if adj[j][l].is_some() {
                    return Err("口扫存在非流形边，请先修复重叠面或分离牙颌".into());
                }
                let parity = forward == (a < b);
                adj[i][k] = Some((j, parity));
                adj[j][l] = Some((i, parity));
            }
        }
    }
    drop(edges);
    let mut flips = vec![None; n];
    let mut main = Vec::new();
    let mut regions = 0;
    for start in 0..n {
        if flips[start].is_some() {
            continue;
        }
        regions += 1;
        let mut ids = vec![start as u32];
        flips[start] = Some(false);
        let mut k = 0;
        while k < ids.len() {
            let i = ids[k] as usize;
            for &(j, parity) in adj[i].iter().flatten() {
                let next = flips[i].unwrap() ^ parity;
                match flips[j] {
                    None => {
                        flips[j] = Some(next);
                        ids.push(j as u32)
                    }
                    Some(old) if old != next => return Err("扫描网格无法统一法线".into()),
                    _ => {}
                }
            }
            k += 1;
        }
        if ids.len() > main.len() {
            main = ids
        }
    }
    if n - main.len() > (n / 200).max(4) {
        return Err(format!(
            "检测到 {regions} 个独立区域，请检查游离牙体或分离的牙龈，每颌导出一份连续口扫"
        ));
    }
    let reverse = main
        .iter()
        .filter(|&&i| flips[i as usize] == Some(true))
        .count()
        * 2
        > main.len();
    for &i in &main {
        if flips[i as usize] != Some(reverse) {
            m.triangles[i as usize].swap(1, 2)
        }
    }
    if main.len() < n {
        main.sort_unstable();
        *m = m.extract_triangles(&main)
    }
    Ok(())
}

pub(super) fn clean(m: &mut TriMesh) -> Result<(), String> {
    if m.positions.iter().any(|v| !v.is_finite())
        || m.triangles
            .iter()
            .flatten()
            .any(|&v| v as usize >= m.positions.len())
    {
        return Err("非法坐标或面索引".into());
    }
    m.weld(0.);
    m.remove_degenerate_triangles(1e-12);
    let mut seen = HashSet::new();
    m.triangles.retain(|&t| {
        let mut key = t;
        key.sort_unstable();
        seen.insert(key)
    });
    drop(seen);
    m.remove_unreferenced_vertices();
    if m.triangles.len() < 4 {
        return Err("有效扫描面过少".into());
    }
    let span = m.bounds().unwrap().size().max_element();
    if !(3.0..=250.).contains(&span) {
        return Err("扫描尺寸异常，请确认输入单位为毫米".into());
    }
    orient(m)
}

pub(super) struct Rim {
    pub outer: Vec<u32>,
    pub patched: usize,
    // A large opening is never patched. At import only, defer a peripheral
    // loop to the guarded cut, which must remove it completely.
    pub openings: Vec<Vec<u32>>,
}

pub(super) fn rim(m: &mut TriMesh, importing: bool) -> Result<Rim, String> {
    let mut loops = m.boundary_loops();
    loops.sort_by_key(Vec::len);
    let main = loops.pop().unwrap_or_default();
    if loops.is_empty() {
        return Ok(Rim {
            outer: main,
            patched: 0,
            openings: vec![],
        });
    }
    // A clip tangent to a folded rim may detach a tiny patch. Never cap
    // a detached piece as if it were a hole in the main arch.
    let mut groups = m.connected_components();
    if groups.len() > 1 {
        groups.sort_by_key(Vec::len);
        let main_faces = groups.pop().unwrap();
        if m.triangles.len() - main_faces.len() > 100 {
            return Err("裁剪会分离大块扫描区域，请减小裁剪量".into());
        }
        *m = m.extract_triangles(&main_faces);
        return rim(m, importing);
    }
    let max = loops.last().unwrap().len();
    let large = |l: &Vec<u32>| {
        let p = m.positions[l[0] as usize];
        l.len() > 96 || l.iter().any(|&v| p.distance(m.positions[v as usize]) > 2.)
    };
    if max >= main.len() || loops.iter().any(large) {
        if importing && max * 4 < main.len() {
            let mut ids = HashSet::new();
            if main
                .iter()
                .chain(loops.iter().flatten())
                .all(|i| ids.insert(*i))
            {
                // Every large loop must independently meet the peripheral
                // tests. Small holes are rechecked on the actual cut mesh.
                loops.retain(large);
                return Ok(Rim {
                    outer: main,
                    patched: 0,
                    openings: loops,
                });
            }
        }
        return Err("检测到多个开口或较大缺损，无法安全补洞，请检查口扫数据".into());
    }
    let n = m.triangles.len();
    // Liepa refinement is only appropriate for uniformly sampled holes.
    // A long fixed rim edge beside very short ones can force unbounded
    // refinement toward that edge, especially on clipped scan fragments.
    for l in &loops {
        let mut max_edge = 0_f64;
        let mut length = 0.;
        for (i, &a) in l.iter().enumerate() {
            let d = m.positions[a as usize].distance(m.positions[l[(i + 1) % l.len()] as usize]);
            max_edge = max_edge.max(d);
            length += d;
        }
        if l.len() > 3 && max_edge * l.len() as f64 > 2. * length {
            return Err("边界存在狭长缺口或孤立区域，请调整裁剪或修复原始扫描".into());
        }
    }
    fill_holes(m, max);
    let mut rest = m.boundary_loops();
    if rest.len() != 1 {
        return Err("存在无法修复的边界分叉，请先清理扫描边缘".into());
    }
    Ok(Rim {
        outer: rest.pop().unwrap(),
        patched: m.triangles.len() - n,
        openings: vec![],
    })
}

// A scanner may export every face inward. Edge parity cannot detect that:
// DentCraft's principal axis is still correct, but its sign can then point
// through the gingival opening. Correct it only on a deep arch with both a
// high outer rim and a broad low surface. Projected lengths and areas avoid
// counting vertical walls or giving denser patches a larger vote.
fn inverted_open_arch(m: &TriMesh, rim: &[u32], axis: DVec3) -> bool {
    if rim.len() < 32 {
        return false;
    }
    let (lo, hi) = m
        .positions
        .iter()
        .map(|p| p.dot(axis))
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), h| {
            (lo.min(h), hi.max(h))
        });
    let depth = hi - lo;
    if depth < 5. {
        return false;
    }
    let mut length = 0.;
    let mut high = 0.;
    for (i, &id) in rim.iter().enumerate() {
        let a = m.positions[id as usize];
        let b = m.positions[rim[(i + 1) % rim.len()] as usize];
        let span = (b - a).cross(axis).length();
        length += span;
        if a.dot(axis).min(b.dot(axis)) > hi - depth * 0.25 {
            high += span;
        }
    }
    if length <= 0. || high < 0.72 * length {
        return false;
    }
    let mut area = 0.;
    let mut low = 0.;
    for i in 0..m.triangles.len() {
        let [a, b, c] = m.triangle(i);
        let projected = (b - a).cross(c - a).dot(axis).abs();
        area += projected;
        if (a + b + c).dot(axis) / 3. < lo + depth * 0.45 {
            low += projected;
        }
    }
    area > 0. && low >= 0.65 * area
}

// RANSAC on the highest point in each 3 mm cell. Limit the search around
// DentCraft's PCA normal so the vertical gingival walls cannot win the vote.
pub(super) fn frame(m: &TriMesh, rim: &[u32]) -> Result<(DQuat, usize), String> {
    // Closed re-imports already have a datum. Use a dominant flat supporting
    // plane when it exists, independent of how the STL was rotated.
    if rim.is_empty() {
        let mut areas = HashMap::new();
        let mut total = 0.;
        for i in 0..m.triangles.len() {
            let cross = m.triangle_cross(i);
            total += cross.length();
            let key = (cross.normalize() * 10000.).round().as_ivec3();
            *areas.entry(key).or_insert(DVec3::ZERO) += cross;
        }
        let mut axes: Vec<_> = areas
            .into_values()
            .filter(|v| v.length() > total * 0.05)
            .collect();
        axes.sort_by(|a, b| b.length_squared().total_cmp(&a.length_squared()));
        for v in axes {
            let up = -v.normalize();
            let min = m
                .positions
                .iter()
                .map(|p| p.dot(up))
                .fold(f64::INFINITY, f64::min);
            let area: f64 = (0..m.triangles.len())
                .filter(|&i| m.triangle(i).iter().all(|p| p.dot(up) - min < 1e-4))
                .map(|i| m.triangle_cross(i).length())
                .sum();
            if area > total * 0.05 {
                return Ok((DQuat::from_rotation_arc(up, DVec3::Z), 0));
            }
        }
    }
    let mut normal = dentcraft_design::occlusal_direction(m)
        .map_err(|_| "无法可靠识别咬合方向，请检查法线方向及牙颌范围")?;
    if inverted_open_arch(m, rim, normal) {
        normal = -normal;
    }
    let q = DQuat::from_rotation_arc(normal, DVec3::Z);
    let mut cells = BTreeMap::new();
    for &v in &m.positions {
        let p = q * v;
        let best = cells
            .entry(((p.x / 3.).floor() as i32, (p.y / 3.).floor() as i32))
            .or_insert(p);
        if p.z > best.z {
            *best = p
        }
    }
    let mut pts: Vec<_> = cells.into_values().collect();
    pts.sort_by(|a, b| b.z.total_cmp(&a.z));
    pts.truncate((pts.len() / 2).max(3));
    let mut seed = 137_u32;
    let mut pick = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        pts[seed as usize % pts.len()]
    };
    let (mut axis, mut votes) = (DVec3::Z, 0);
    for _ in 0..256 {
        let a = pick();
        let mut n = (pick() - a).cross(pick() - a).normalize_or_zero();
        if n.z < 0. {
            n = -n
        }
        if n.z < 12_f64.to_radians().cos() {
            continue;
        }
        let count = pts.iter().filter(|&&p| (p - a).dot(n).abs() < 0.6).count();
        if count > votes && count >= 8 {
            axis = n;
            votes = count
        }
    }
    let align = DQuat::from_rotation_arc(axis, DVec3::Z) * q;
    let yaw = dentcraft_design::arch_front(m, align.inverse() * DVec3::Z)
        .map(|dir| {
            let f = align * dir;
            (-f.x).atan2(-f.y)
        })
        .unwrap_or(0.);
    Ok((DQuat::from_rotation_z(yaw) * align, votes))
}
// Constrain correction to vertices of proven intersecting faces. A hard
// displacement bound applies relative to the input, across all iterations.
pub(super) fn fix_folds(m: &mut TriMesh) -> Result<Vec<(usize, DVec3)>, String> {
    let mut pairs = super::crossings(m, 0);
    if pairs.is_empty() {
        return Ok(Vec::new());
    }
    let original = m.positions.clone();
    let adj = m.vertex_adjacency();
    let fail = "原始口扫存在较大自交或边界折叠，请先在扫描软件中修复";
    let mut touched = HashSet::new();
    for _ in 0..10 {
        let mut bad = HashSet::new();
        for [a, b] in pairs {
            for &v in m.triangles[a].iter().chain(&m.triangles[b]) {
                touched.insert(v);
                bad.insert(v);
            }
        }
        if touched.len() > 64 {
            return Err(fail.into());
        }
        let mut updates = vec![];
        for v in bad {
            let i = v as usize;
            let nb = adj.neighbors(v);
            let center =
                nb.iter().map(|&j| m.positions[j as usize]).sum::<DVec3>() / nb.len() as f64;
            let p = m.positions[i].lerp(center, 0.5);
            updates.push((i, original[i] + (p - original[i]).clamp_length_max(0.10)));
        }
        for (i, p) in updates {
            m.positions[i] = p
        }
        let patch: Vec<_> = m
            .triangles
            .iter()
            .copied()
            .filter(|t| t.iter().any(|v| touched.contains(v)))
            .collect();
        let subset = TriMesh::new(m.positions.clone(), patch);
        let hits = super::crossings(&subset, 0);
        if hits.is_empty() {
            return Ok(touched
                .into_iter()
                .map(|i| (i as usize, original[i as usize]))
                .collect());
        }
        let remap: Vec<_> = m
            .triangles
            .iter()
            .enumerate()
            .filter(|(_, t)| t.iter().any(|v| touched.contains(v)))
            .map(|(i, _)| i)
            .collect();
        pairs = hits.iter().map(|ab| ab.map(|j| remap[j])).collect();
    }
    Err(fail.into())
}
