//! Signed distance for the interior reachable from the bottom. Never
//! reconstruct the outer surface from these samples.
use super::{ModelBuilder, audit};
use dentcraft_mesh::{Bvh, TriMesh};
use glam::DVec3;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl ModelBuilder {
    /// [origin x, y, z, step, nx, ny, nz, ...x-fastest samples].
    pub fn cavity_field(&self) -> Result<Vec<f32>, JsValue> {
        let m = self
            .mesh()
            .ok_or_else(|| JsValue::from_str("需要已验证的实心模型"))?;
        let bounds = m.bounds().unwrap();
        let step = 0.5;
        let origin = (bounds.min - DVec3::splat(step)).as_vec3().as_dvec3();
        let [nx, ny, nz] = (bounds.size() / step)
            .ceil()
            .as_usizevec3()
            .to_array()
            .map(|n| n + 3);
        if nx * ny * nz > 2_500_000 {
            return Err(JsValue::from_str("模型超过空心化距离场的内存限制"));
        }
        let mut grid = vec![
            origin.x as f32,
            origin.y as f32,
            origin.z as f32,
            step as f32,
            nx as f32,
            ny as f32,
            nz as f32,
        ];
        grid.resize(7 + nx * ny * nz, -step as f32);
        let bvh = Bvh::build(m);
        // Cast only from the planar floor. Stop at the first exit, so thin
        // undercuts or isolated lobes above the gingiva cannot trap a void.
        for y in 0..ny {
            for x in 0..nx {
                let base = origin + DVec3::new(x as f64, y as f64, 0.) * step;
                let Some(entry) = bvh.raycast(m, base, DVec3::Z) else {
                    continue;
                };
                if entry.point.z.abs() > 1e-6 {
                    continue;
                }
                let Some(exit) = bvh.raycast(m, entry.point + DVec3::Z * 1e-5, DVec3::Z) else {
                    continue;
                };
                for z in 2..nz {
                    let p = base + DVec3::Z * (z as f64 * step);
                    if p.z >= exit.point.z {
                        break;
                    }
                    let d = bvh
                        .closest_point(m, p)
                        .ok_or_else(|| JsValue::from_str("距离场查询失败"))?
                        .distance;
                    grid[7 + x + nx * (y + ny * z)] = d as f32
                }
            }
        }
        Ok(grid)
    }
}

/// Check the actual binary32 Boolean result, including manifold vertex fans,
/// connectivity and self-intersection. Only this entry can export a modified solid.
#[wasm_bindgen]
pub struct PrintPart(TriMesh);

#[wasm_bindgen]
impl PrintPart {
    pub fn positions(&self) -> Vec<f32> {
        super::xyz(&self.0.positions)
    }
    pub fn indices(&self) -> Vec<u32> {
        self.0.triangles.iter().flatten().copied().collect()
    }
    pub fn stl(&self) -> Vec<u8> {
        dentcraft_io::write_stl_binary(&self.0)
    }
    pub fn volume(&self) -> f64 {
        self.0.signed_volume()
    }
}

#[wasm_bindgen]
pub fn checked_print_part(positions: &[f32], indices: &[u32]) -> Result<PrintPart, JsValue> {
    if positions.len() % 3 != 0
        || indices.len() % 3 != 0
        || indices.len() < 12
        || indices.iter().any(|&v| v as usize >= positions.len() / 3)
    {
        return Err(JsValue::from_str("布尔结果为空或索引无效"));
    }
    let mut m = TriMesh::new(
        positions
            .chunks_exact(3)
            .map(|p| DVec3::new(p[0] as f64, p[1] as f64, p[2] as f64))
            .collect(),
        indices
            .chunks_exact(3)
            .map(|t| [t[0], t[1], t[2]])
            .collect(),
    );
    // Decimal rounding during CSG -> STL can collapse edges. Only merge
    // identical binary32 coordinates. Revalidate every edge after welding.
    m.weld(0.);
    m.remove_unreferenced_vertices();
    if m.triangles.len() < 4 {
        return Err(JsValue::from_str("布尔结果退化"));
    }
    audit(&m).map_err(|e| JsValue::from_str(&e))?;
    Ok(PrintPart(m))
}
