//! 开发探针：比较天然牙与预备体在咬合侧不同带高/法线阈值下的平坦度指标。

use dentcraft_mesh::TriMesh;

fn split(mesh: &TriMesh) -> Vec<TriMesh> {
    let n = mesh.positions.len();
    let mut parent: Vec<u32> = (0..n as u32).collect();
    fn find(p: &mut [u32], mut x: u32) -> u32 {
        while p[x as usize] != x {
            p[x as usize] = p[p[x as usize] as usize];
            x = p[x as usize];
        }
        x
    }
    for t in &mesh.triangles {
        for &v in &t[1..] {
            let a = find(&mut parent, t[0]);
            let b = find(&mut parent, v);
            if a != b {
                parent[b as usize] = a;
            }
        }
    }
    let mut root_label = vec![u32::MAX; n];
    let mut count = 0usize;
    for t in &mesh.triangles {
        for &v in t {
            let r = find(&mut parent, v) as usize;
            if root_label[r] == u32::MAX {
                root_label[r] = count as u32;
                count += 1;
            }
        }
    }
    let labels: Vec<u32> = (0..n)
        .map(|i| root_label[find(&mut parent, i as u32) as usize])
        .collect();
    let mut subs: Vec<TriMesh> = (0..count)
        .map(|_| TriMesh::default())
        .collect();
    let mut remap = vec![u32::MAX; n];
    for t in &mesh.triangles {
        let c = labels[t[0] as usize] as usize;
        let mut nt = [0u32; 3];
        for k in 0..3 {
            let v = t[k] as usize;
            if remap[v] == u32::MAX {
                remap[v] = subs[c].positions.len() as u32;
                subs[c].positions.push(mesh.positions[v]);
            }
            nt[k] = remap[v];
        }
        subs[c].triangles.push(nt);
    }
    subs
}

/// direction: 咬合方向（-1 表示朝 -Z，1 表示朝 +Z）。返回 (band内朝咬合侧面积占比, 其中法线|cos|≥cos_lim 的占比)。
fn score(mesh: &TriMesh, dir: f64, band: f64, cos_lim: f64) -> (f64, f64) {
    let b = mesh.bounds().unwrap();
    let (zmin, zmax) = if dir > 0.0 {
        (b.max.z - band, b.max.z)
    } else {
        (b.min.z, b.min.z + band)
    };
    let mut total = 0.0;
    let mut facing = 0.0;
    let mut flat = 0.0;
    for t in &mesh.triangles {
        let a = mesh.positions[t[0] as usize];
        let bb = mesh.positions[t[1] as usize];
        let c = mesh.positions[t[2] as usize];
        let avg = (a.z + bb.z + c.z) / 3.0;
        if avg < zmin || avg > zmax {
            continue;
        }
        let cross = (bb - a).cross(c - a);
        let area = 0.5 * cross.length();
        if area <= 1e-12 {
            continue;
        }
        let nz = if cross.length() > 0.0 {
            (cross.z / cross.length()) * dir
        } else {
            0.0
        };
        total += area;
        if nz > 0.0 {
            facing += area;
            if nz >= cos_lim {
                flat += area;
            }
        }
    }
    if total <= 1e-9 {
        (0.0, 0.0)
    } else {
        (facing / total, flat / total)
    }
}

/// 咬合侧极值附近的“平台”面积（顶点均在距咬合极值 band 内、且法线朝向咬合方向 ≥ cos_lim）
/// 与牙冠咬合投影面积（sum area*|n·dir|）之比。
fn plateau(mesh: &TriMesh, dir: f64, band: f64, cos_lim: f64) -> (f64, f64, f64) {
    let b = mesh.bounds().unwrap();
    let extreme = if dir > 0.0 { b.max.z } else { b.min.z };
    let mut proj = 0.0;
    let mut plateau = 0.0;
    let mut flat_band = 0.0;
    for t in &mesh.triangles {
        let a = mesh.positions[t[0] as usize];
        let bb = mesh.positions[t[1] as usize];
        let c = mesh.positions[t[2] as usize];
        let cross = (bb - a).cross(c - a);
        let len = cross.length();
        if len <= 1e-12 {
            continue;
        }
        let area = 0.5 * len;
        let nz = (cross.z / len) * dir;
        proj += area * nz.abs();
        let (lo, hi) = {
            let z0 = a.z.min(bb.z).min(c.z);
            let z1 = a.z.max(bb.z).max(c.z);
            (z0, z1)
        };
        let near_flat = if dir > 0.0 { hi <= extreme + 1e-6 && lo >= extreme - band } else { lo >= extreme - 1e-6 && hi <= extreme + band };
        if near_flat && nz >= cos_lim {
            plateau += area;
        }
        let avg = (a.z + bb.z + c.z) / 3.0;
        let in_band = if dir > 0.0 { avg >= extreme - 1.0 } else { avg <= extreme + 1.0 };
        if in_band && nz >= cos_lim {
            flat_band += area;
        }
    }
    if proj <= 1e-9 {
        (0.0, 0.0, 0.0)
    } else {
        (plateau / proj, flat_band / proj, proj)
    }
}

mod common;

fn main() {
    let dir = std::env::args().nth(1).unwrap_or_else(|| common::FIXTURES.into());
    let bytes = std::fs::read(format!("{dir}/mouth-upper.ply")).unwrap();
    let upper = dentcraft_io::read_ply(&bytes).expect("read upper");
    let bytes = std::fs::read(format!("{dir}/mouth-lower.ply")).unwrap();
    let lower = dentcraft_io::read_ply(&bytes).expect("read lower");
    for (label, mesh, dir) in [("UPPER", &upper, -1.0), ("LOWER", &lower, 1.0)] {
        println!("=== {label} ===");
        for (ci, sub) in split(mesh).into_iter().enumerate() {
            let Some(b) = sub.bounds() else { continue };
            let max_dim = (b.max.x - b.min.x).max(b.max.y - b.min.y).max(b.max.z - b.min.z);
            if max_dim > 20.0 || sub.triangle_count() < 200 || max_dim < 2.0 {
                continue;
            }
            let mut line = format!(
                "comp {ci:2} tris {:6} h {:5.2} z[{:.2},{:.2}] ",
                sub.triangle_count(),
                b.max.z - b.min.z,
                b.min.z,
                b.max.z
            );
            let (p, f, proj) = plateau(&sub, dir, 0.3, 0.99);
            let bbox_area = (b.max.x - b.min.x) * (b.max.y - b.min.y);
            line.push_str(&format!(
                "area{:.1} bbox{:.1} r_bbox{:.3} r_proj{:.3} ",
                p * proj,
                bbox_area,
                p * proj / bbox_area,
                p
            ));
            println!("{line}");
        }
    }
}
