//! Lossless indexed crown draft snapshots.
//! A draft stores the actual indexed surface. Saving as STL here would reorder
//! vertex IDs, lose mask correspondence and round all coordinates to f32.
use super::{
    BuildParams, Bvh, CrownEditor, DVec3, ImportedMesh, ShellGuard, TriMesh, make_crown_editor,
};
use wasm_bindgen::prelude::*;

const VERSION: &[u8; 8] = b"AIBOD01 ";
const BAD: &str = "牙冠草稿不完整或版本不兼容，未替换当前牙冠";
fn put_count(out: &mut Vec<u8>, n: usize) {
    out.extend((n as u32).to_le_bytes());
}
fn put_points(out: &mut Vec<u8>, points: &[DVec3]) {
    put_count(out, points.len());
    for p in points {
        for x in p.to_array() {
            out.extend(x.to_le_bytes());
        }
    }
}
fn put_mesh(out: &mut Vec<u8>, mesh: &TriMesh) {
    put_points(out, &mesh.positions);
    put_count(out, mesh.triangle_count());
    for i in mesh.triangles.iter().flatten() {
        out.extend(i.to_le_bytes());
    }
}
// Simple corruption check for browser storage.
fn check(bytes: &[u8]) -> u32 {
    bytes
        .iter()
        .fold(0x811c9dc5, |h, &v| (h ^ v as u32).wrapping_mul(16777619))
}

#[wasm_bindgen]
impl CrownEditor {
    pub fn crown_draft(&self) -> Result<Vec<u8>, JsValue> {
        if self.stroke_active {
            return Err(JsValue::from_str("请先结束当前笔画再保存"));
        }
        let mut bytes = VERSION.to_vec();
        put_mesh(&mut bytes, &self.mesh);
        put_count(&mut bytes, self.outer_offset);
        put_count(&mut bytes, self.anchors.len());
        for &i in &self.anchors {
            put_count(&mut bytes, i);
        }
        for w in self.sculpt_mask() {
            bytes.extend(w.to_le_bytes());
        }
        let imported = self.imported_shell();
        if let Some(g) = self.shell.as_ref().or(imported.as_ref()) {
            bytes.push(1);
            put_mesh(&mut bytes, &g.inner);
            put_points(&mut bytes, &g.margin);
            for v in [
                g.axis.x,
                g.axis.y,
                g.axis.z,
                g.params.min_wall,
                g.params.min_occlusal,
                g.params.margin_thickness,
                g.params.thickness_ramp,
            ] {
                bytes.extend(v.to_le_bytes());
            }
        } else {
            bytes.push(0);
        }
        bytes.extend(check(&bytes).to_le_bytes());
        Ok(bytes)
    }
}

struct Reader<'a>(&'a [u8]);
impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Option<[u8; N]> {
        let (bytes, rest) = self.0.split_at_checked(N)?;
        self.0 = rest;
        bytes.try_into().ok()
    }
    fn number(&mut self) -> Option<f64> {
        let v = f64::from_le_bytes(self.take()?);
        v.is_finite().then_some(v)
    }
    fn index(&mut self) -> Option<usize> {
        Some(u32::from_le_bytes(self.take()?) as usize)
    }
    fn count(&mut self, size: usize) -> Option<usize> {
        let n = self.index()?;
        (n <= self.0.len() / size).then_some(n)
    }
    fn point(&mut self) -> Option<DVec3> {
        Some(DVec3::new(self.number()?, self.number()?, self.number()?))
    }
    fn points(&mut self) -> Option<Vec<DVec3>> {
        let n = self.count(24)?;
        (0..n).map(|_| self.point()).collect()
    }
    fn mesh(&mut self) -> Option<TriMesh> {
        let points = self.points()?;
        let n = self.count(12)?;
        if points.len() < 3 || n == 0 {
            return None;
        }
        let mut faces = Vec::with_capacity(n);
        for _ in 0..n {
            let t = [self.index()?, self.index()?, self.index()?];
            if t.iter().any(|&i| i >= points.len()) || t[0] == t[1] || t[1] == t[2] || t[0] == t[2]
            {
                return None;
            }
            faces.push(t.map(|i| i as u32));
        }
        Some(TriMesh::new(points, faces))
    }
}

fn decode(data: &[u8]) -> Option<CrownEditor> {
    let (body, tag) = data.split_at_checked(data.len().checked_sub(4)?)?;
    if check(body).to_le_bytes() != tag {
        return None;
    }
    let mut r = Reader(body.strip_prefix(VERSION)?);
    let mesh = r.mesh()?;
    let n = mesh.vertex_count();
    let offset = r.index()?;
    if offset >= n {
        return None;
    }
    let n_anchors = r.count(4)?;
    if n_anchors > n {
        return None;
    }
    let anchors: Vec<usize> = (0..n_anchors)
        .map(|_| r.index().filter(|&v| v < n))
        .collect::<Option<_>>()?;
    let weights: Vec<_> = (0..n)
        .map(|_| Some(f32::from_le_bytes(r.take()?)))
        .collect::<Option<_>>()?;
    if weights.iter().any(|w| !(0.0..=1.).contains(w)) {
        return None;
    }
    let guard = match r.take::<1>()?[0] {
        0 => None,
        1 => {
            let inner = r.mesh()?;
            let margin = r.points()?;
            let axis = r.point()?;
            let params = BuildParams {
                min_wall: r.number()?,
                min_occlusal: r.number()?,
                margin_thickness: r.number()?,
                thickness_ramp: r.number()?,
            };
            if !axis.is_normalized()
                || margin.len() < 3
                || inner.vertex_count() < offset
                || offset == 0
                || [
                    params.min_wall,
                    params.min_occlusal,
                    params.margin_thickness,
                    params.thickness_ramp,
                ]
                .iter()
                .any(|&v| v <= 0.)
            {
                return None;
            }
            Some(ShellGuard {
                bvh: Bvh::build(&inner),
                inner,
                margin,
                axis,
                params,
            })
        }
        _ => return None,
    };
    if !r.0.is_empty() {
        return None;
    }
    let mut editor = make_crown_editor(&ImportedMesh::new(mesh, None)).ok()?;
    editor.outer_offset = offset;
    editor.original_offset = offset;
    editor.anchors.clone_from(&anchors);
    editor.original_anchors = anchors;
    editor.original_guard = guard.clone().map(Box::new);
    editor.shell = guard;
    if weights.iter().any(|&w| w > 0.) {
        editor.set_sculpt_mask(&weights).ok()?;
    }
    Some(editor)
}

#[wasm_bindgen]
pub fn restore_crown_draft(data: &[u8]) -> Result<CrownEditor, JsValue> {
    decode(data).ok_or_else(|| JsValue::from_str(BAD))
}

// Separate, versioned companion to the existing draft format. Keep the exact
// undo deltas on the same indexed mesh without loading them for thumbnail views.
// Topology replacement and rigid pose are explicit history boundaries.
use super::{SCULPT_HISTORY_LIMIT, tools::CrownUndo};

fn put_edits(out: &mut Vec<u8>, entries: &[(u32, DVec3)]) {
    put_count(out, entries.len());
    for &(i, p) in entries {
        out.extend(i.to_le_bytes());
        for x in p.to_array() {
            out.extend(x.to_le_bytes());
        }
    }
}
fn read_edits(r: &mut Reader, n: usize, offset: usize) -> Option<Vec<(u32, DVec3)>> {
    let len = r.count(28)?;
    (0..len)
        .map(|_| {
            let i = r.index().filter(|i| (offset..n).contains(i))?;
            Some((i as u32, r.point()?))
        })
        .collect()
}

#[wasm_bindgen]
impl CrownEditor {
    pub fn case_history(&self) -> Vec<u8> {
        let mut out = b"AIBOH01 ".to_vec();
        let start = self
            .undo
            .iter()
            .rposition(|v| matches!(v, CrownUndo::Pose(..) | CrownUndo::Mesh(..)))
            .map_or(0, |i| i + 1);
        put_count(&mut out, self.mesh.vertex_count());
        put_count(&mut out, self.mesh.triangle_count());
        put_count(&mut out, self.outer_offset);
        put_count(&mut out, self.undo.len() - start);
        for item in &self.undo[start..] {
            match item {
                CrownUndo::Verts(v) => {
                    out.push(0);
                    put_edits(&mut out, v);
                }
                CrownUndo::Edges(faces) => {
                    out.push(1);
                    put_count(&mut out, faces.len());
                    for (i, t) in faces {
                        put_count(&mut out, *i);
                        for v in t {
                            out.extend(v.to_le_bytes());
                        }
                    }
                }
                _ => unreachable!(),
            }
        }
        put_count(&mut out, self.redo.len());
        for item in &self.redo {
            put_edits(&mut out, item);
        }
        out.extend(check(&out).to_le_bytes());
        out
    }

    pub fn restore_case_history(
        &mut self,
        data: &[u8],
        source: &CrownEditor,
    ) -> Result<(), JsValue> {
        self.read_history(data, source)
            .ok_or_else(|| JsValue::from_str("病例的编辑记录与牙冠不匹配"))
    }
}

impl CrownEditor {
    pub(super) fn read_history(&mut self, data: &[u8], source: &CrownEditor) -> Option<()> {
        let (body, tag) = data.split_at_checked(data.len().checked_sub(4)?)?;
        if check(body).to_le_bytes() != tag {
            return None;
        }
        let mut r = Reader(body.strip_prefix(b"AIBOH01 ")?);
        let n = self.mesh.vertex_count();
        let f = self.mesh.triangle_count();
        let offset = self.outer_offset;
        if r.index()? != n || r.index()? != f || r.index()? != offset {
            return None;
        }
        let len = r.index().filter(|&v| v <= SCULPT_HISTORY_LIMIT)?;
        let mut undo = Vec::with_capacity(len);
        for _ in 0..len {
            undo.push(match r.take::<1>()?[0] {
                0 => CrownUndo::Verts(read_edits(&mut r, n, offset)?),
                1 => {
                    let count = r.count(16).filter(|&v| v <= f)?;
                    let mut entries = Vec::with_capacity(count);
                    for _ in 0..count {
                        let i = r.index().filter(|&v| v < f)?;
                        let mut face = [0; 3];
                        for v in &mut face {
                            *v = r.index().filter(|v| (offset..n).contains(v))? as u32;
                        }
                        if face[0] == face[1] || face[0] == face[2] || face[1] == face[2] {
                            return None;
                        }
                        entries.push((i, face));
                    }
                    CrownUndo::Edges(entries)
                }
                _ => return None,
            });
        }
        let count = r.index().filter(|&v| v <= SCULPT_HISTORY_LIMIT - len)?;
        let redo = (0..count)
            .map(|_| read_edits(&mut r, n, offset))
            .collect::<Option<Vec<_>>>()?;
        if !r.0.is_empty() {
            return None;
        }
        if n == source.mesh.vertex_count()
            && f == source.mesh.triangle_count()
            && offset == source.outer_offset
        {
            if self.mesh.positions[..offset] != source.mesh.positions[..offset] {
                return None;
            }
            self.original_mesh = source.original_mesh.clone();
            self.original_guard = source.original_guard.clone();
        } else if offset != 0 {
            return None;
        }
        self.undo = undo;
        self.redo = redo;
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_index_and_mask_round_trip_and_corruption_rejection() {
        let mut mesh = TriMesh::new(
            vec![DVec3::X, DVec3::Y, DVec3::Z, DVec3::ZERO],
            vec![[0, 1, 2], [0, 2, 3], [2, 1, 3], [1, 0, 3]],
        );
        mesh.positions[0].x += 1e-10;
        let mut editor = make_crown_editor(&ImportedMesh::new(mesh, None)).unwrap();
        editor.set_sculpt_mask(&[0., 0.5, 1., 0.25]).unwrap();
        let mut data = editor.crown_draft().unwrap();
        let later = decode(&data).unwrap();
        assert_eq!(later.mesh.positions, editor.mesh.positions);
        assert_eq!(later.mesh.triangles, editor.mesh.triangles);
        assert_eq!(later.sculpt_mask(), editor.sculpt_mask());
        assert_eq!(later.crown_draft().unwrap(), data);
        assert!(decode(&data[..data.len() - 1]).is_none());
        data[19] ^= 1;
        assert!(decode(&data).is_none());
    }
}
