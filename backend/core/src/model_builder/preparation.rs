//! Replay only the current preparation's sparse vertex edits on a fresh jaw.
//! The editor's source IDs refer to the imported, welded mesh, not raw PLY
//! rows or the PCA/trimmed print mesh. Never match a nearby opposing surface.

use super::ModelBuilder;
use dentcraft_mesh::TriMesh;
use glam::{DQuat, DVec3};
use std::collections::{HashMap, HashSet};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl ModelBuilder {
    #[allow(clippy::too_many_arguments)]
    pub fn with_preparation(
        data: &[u8],
        kind: &str,
        ids: &[u32],
        before: &[f32],
        after: &[f32],
        vertices: u32,
        faces: u32,
    ) -> Result<ModelBuilder, JsValue> {
        // Use the exact same parser and seam welding as the crown editor.
        let mut mesh = crate::api::parse_mesh(data, kind)?;
        let points = apply(&mut mesh, ids, before, after, vertices, faces)
            .map_err(|s| JsValue::from_str(&s))?;
        Self::from_scan(mesh, points).map_err(|s| JsValue::from_str(&s))
    }
}

fn key(p: DVec3) -> [u64; 3] {
    p.to_array().map(|x| if x == 0. { 0 } else { x.to_bits() })
}

fn apply(
    mesh: &mut TriMesh,
    ids: &[u32],
    before: &[f32],
    after: &[f32],
    vertices: u32,
    faces: u32,
) -> Result<Vec<DVec3>, String> {
    if mesh.positions.len() != vertices as usize
        || mesh.triangles.len() != faces as usize
        || ids.is_empty()
        || ids.len() > mesh.positions.len()
        || ids.len().checked_mul(3) != Some(before.len())
        || after.len() != before.len()
    {
        return Err("预备体与原始牙颌网格不匹配，请重新定位目标牙".into());
    }
    let mut moves = HashMap::with_capacity(ids.len());
    let mut destinations = HashSet::with_capacity(ids.len());
    for (i, &v) in ids.iter().enumerate() {
        let p = *mesh.positions.get(v as usize).ok_or("预备体顶点编号无效")?;
        let old = &before[3 * i..3 * i + 3];
        let new = &after[3 * i..3 * i + 3];
        if !p.is_finite() || p.as_vec3().to_array() != old || old == new {
            return Err("预备体原始坐标不匹配，请重新选择正确的牙颌文件".into());
        }
        let mut q = p;
        for k in 0..3 {
            if old[k] != new[k] {
                q[k] = new[k] as f64;
            }
        }
        if !q.is_finite() || moves.insert(v, q).is_some() || !destinations.insert(key(q)) {
            return Err("预备体修改含无效坐标或重复顶点".into());
        }
    }
    for (i, &p) in mesh.positions.iter().enumerate() {
        if destinations.contains(&key(p)) && !moves.contains_key(&(i as u32)) {
            return Err("预备体修改与未编辑的牙面顶点重合，请复核笔刷".into());
        }
    }
    // A region brush knows only its extracted neighbourhood. Validate all
    // incident faces, including those just outside the original patch.
    for (i, t) in mesh.triangles.iter().enumerate() {
        if t.iter().any(|v| moves.contains_key(v)) {
            let [a, b, c] = t.map(|v| *moves.get(&v).unwrap_or(&mesh.positions[v as usize]));
            let cross = (b - a).cross(c - a);
            if cross.length_squared() <= 4e-24 || cross.dot(mesh.triangle_cross(i)) <= 0. {
                return Err("预备体修整在整颌网格上产生折叠，请减小笔刷力度".into());
            }
        }
    }
    for (&id, &p) in &moves {
        mesh.positions[id as usize] = p;
    }
    Ok(moves.into_values().collect())
}

// Check before binary32 export rounding. Both sides underwent the same two
// rigid rotations. No nearest-neighbour tolerance can hide a lost brush edit.
pub(super) fn verify_retained(m: &TriMesh, edited: &[DVec3], q: DQuat) -> Result<(), String> {
    if edited.is_empty() {
        return Ok(());
    }
    let mut missing: HashSet<_> = edited.iter().map(|p| key(q * *p)).collect();
    for &p in &m.positions {
        missing.remove(&key(p));
        if missing.is_empty() {
            return Ok(());
        }
    }
    Err(format!(
        "清理或裁剪改变了 {} 个修整点，请减小裁剪量或复核预备体",
        missing.len()
    ))
}
