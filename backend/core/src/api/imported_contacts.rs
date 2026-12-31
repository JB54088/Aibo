//! Local, read-only checks for an imported crown. No volume sign is inferred
//! for an open scan, and no imported fragment enters the adaptation solver.
use super::{CrownEditor, DVec3, ImportedMesh, patch_fit::LocalFlank};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct ImportedContactMap(LocalFlank);

#[wasm_bindgen]
impl ImportedMesh {
    /// Cache the immutable scan's BVH and unreliable border mask. The supplied
    /// direction points from this surface towards the restoration.
    pub fn imported_contact_map(&self, x: f64, y: f64, z: f64) -> Option<ImportedContactMap> {
        LocalFlank::imported((*self.mesh).clone(), DVec3::new(x, y, z)).map(ImportedContactMap)
    }
}

#[wasm_bindgen]
impl ImportedContactMap {
    /// [minimum, area, crossing face count, local band, outer samples ...].
    /// Unsupported vertices use NaN. If no sample is reliable only the header
    /// is returned. Crossings are always recomputed against the active mesh.
    pub fn measure(&self, editor: &CrownEditor) -> Vec<f32> {
        self.0.imported_samples(&editor.mesh, editor.outer_offset)
    }
}
