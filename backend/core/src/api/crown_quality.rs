//! Check before mutating positions or recording undo. Full checks also catch
//! pre-existing defects in an imported crown which a local brush never touched.
use super::{CrownEditor, DVec3, TriMesh};
use crate::intersections::{first_intersection, first_new_intersection};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl CrownEditor {
    /// Two zero-based face indices in the current topology, or an empty array.
    pub fn self_intersection(&self) -> Vec<u32> {
        first_intersection(&self.mesh).map_or_else(Vec::new, Vec::from)
    }
}

pub(super) fn check_moves(
    mesh: &TriMesh,
    moved: &[(u32, DVec3, DVec3)],
) -> Result<(), JsValue> {
    if let Some([a, b]) = first_new_intersection(mesh, moved) {
        return Err(JsValue::from_str(&format!(
            "此操作会导致网格自交（面 {a} 与 {b}），未应用。请减小位移或笔刷力度"
        )));
    }
    Ok(())
}

pub(super) fn check_surface(mesh: &TriMesh) -> Result<(), JsValue> {
    if let Some([a, b]) = first_intersection(mesh) {
        return Err(JsValue::from_str(&format!(
            "牙冠网格自交（面 {a} 与 {b}），请修复后重试"
        )));
    }
    Ok(())
}
