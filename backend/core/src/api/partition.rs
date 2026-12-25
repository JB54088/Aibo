//! Optional Aibo wall partition in binary STL's 80-byte header. All facets
//! stay standard. Losing or modifying the hint falls back to directional rays.
use super::{BuildParams, Bvh, CrownEditor, DVec3, ShellGuard, TriMesh, normalize_format};
const MAGIC: &[u8; 8] = b"AIBOW01 ";

// A change detector for accidental rewrites, not an authenticity check.
fn checksum(bytes: &[u8]) -> u32 {
    bytes.iter().fold(2166136261, |h, b| {
        (h ^ u32::from(*b)).wrapping_mul(16777619)
    })
}

#[derive(Clone, Copy)]
pub(super) struct WallPartition {
    pub offset: usize,
    faces: usize,
    params: BuildParams,
}

impl WallPartition {
    pub fn from_inner(mesh: &TriMesh, params: BuildParams) -> Self {
        Self {
            offset: mesh.positions.len(),
            faces: mesh.triangles.len(),
            params,
        }
    }

    pub fn write(self, bytes: &mut [u8], format: &str) {
        if normalize_format(format) != "stl" || self.params.min_occlusal != self.params.min_wall {
            return;
        }
        bytes[..8].copy_from_slice(MAGIC);
        bytes[12..16].copy_from_slice(&(self.offset as u32).to_le_bytes());
        bytes[16..20].copy_from_slice(&(self.faces as u32).to_le_bytes());
        bytes[20..28].copy_from_slice(&self.params.min_wall.to_le_bytes());
        bytes[28..36].copy_from_slice(&self.params.margin_thickness.to_le_bytes());
        bytes[36..44].copy_from_slice(&self.params.thickness_ramp.to_le_bytes());
        let check = checksum(&bytes[12..]);
        bytes[8..12].copy_from_slice(&check.to_le_bytes());
    }

    pub fn read(bytes: &[u8], mesh: &TriMesh) -> Option<Self> {
        if bytes.len() < 84
            || !bytes.starts_with(MAGIC)
            || bytes.len() != 84 + mesh.triangles.len() * 50
            || bytes[8..12] != checksum(&bytes[12..]).to_le_bytes()
        {
            return None;
        }
        let offset = u32::from_le_bytes(bytes[12..16].try_into().ok()?) as usize;
        let faces = u32::from_le_bytes(bytes[16..20].try_into().ok()?) as usize;
        let min_wall = f64::from_le_bytes(bytes[20..28].try_into().ok()?);
        let margin_thickness = f64::from_le_bytes(bytes[28..36].try_into().ok()?);
        let thickness_ramp = f64::from_le_bytes(bytes[36..44].try_into().ok()?);
        if !(0.05..=5.).contains(&min_wall)
            || !(0.01..=min_wall).contains(&margin_thickness)
            || !(0.01..=100.).contains(&thickness_ramp)
            || !(3..mesh.positions.len()).contains(&offset)
            || !(1..mesh.triangles.len()).contains(&faces)
            || !mesh.is_closed()
            || !mesh.is_consistently_oriented()
            || mesh.triangles[..faces].iter().flatten().copied().max()? as usize + 1 != offset
            || mesh.triangles[faces..]
                .iter()
                .any(|t| t.iter().all(|&v| (v as usize) < offset))
        {
            return None;
        }
        let params = BuildParams {
            min_wall,
            min_occlusal: min_wall,
            margin_thickness,
            thickness_ramp,
        };
        Some(Self {
            offset,
            faces,
            params,
        })
    }
}

impl CrownEditor {
    pub(super) fn imported_shell(&self) -> Option<ShellGuard> {
        let part = self.partition?;
        if self.mesh.triangles != self.original_mesh.triangles || self.outer_offset != part.offset {
            return None;
        }
        // Rebuild from current coordinates, including user transformations and undo.
        let inner = TriMesh::new(
            self.mesh.positions[..part.offset].to_vec(),
            self.mesh.triangles[..part.faces].to_vec(),
        );
        let loops = inner.boundary_loops();
        if loops.len() != 1 || loops[0].len() < 3 {
            return None;
        }
        let margin = loops[0]
            .iter()
            .map(|&i| inner.positions[i as usize])
            .collect();
        // Both wall targets are identical, so required_thickness is axis-independent here.
        Some(ShellGuard {
            bvh: Bvh::build(&inner),
            inner,
            margin,
            params: part.params,
            axis: DVec3::Z,
        })
    }
}
