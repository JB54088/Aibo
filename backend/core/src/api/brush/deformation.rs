//! An ARAP region is selected once, in the coordinates at pointer down.
//! Each trial is solved from that rest shape, never from a previous preview.
use super::{
    Stamp, Surface,
    arap::{Arap, Workspace},
    facing,
    rbf::Field,
    smooth,
};
use dentcraft_mesh::TriMesh;
use glam::{DQuat, DVec3};
use std::collections::HashMap;

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Translate,
    Rotate,
    Scale,
    Occlusal,
}

#[derive(Clone, Copy)]
pub(super) struct Command {
    kind: Kind,
    axis: DVec3,
    amount: f64,
    core: f64,
    refine: bool,
}

impl super::Profile {
    pub(in crate::api) fn is_release(self, delta: DVec3) -> bool {
        self.deform
            .is_some_and(|c| c.refine && c.amount == 0. && delta == DVec3::ZERO)
    }
}

impl Command {
    // Appended to the existing falloff and optional face/barycentric data.
    pub(super) fn read(data: &[f64]) -> Result<Self, &'static str> {
        if data.len() != 7
            || !data.iter().all(|v| v.is_finite())
            || !(0.1..=0.65).contains(&data[5])
            || !matches!(data[6], 0. | 1.)
        {
            return Err("保形变形参数无效");
        }
        let kind = match data[0] {
            0. => Kind::Translate,
            1. => Kind::Rotate,
            2. => Kind::Scale,
            3. => Kind::Occlusal,
            _ => return Err("未知保形变形工具"),
        };
        let axis = DVec3::from_slice(&data[1..])
            .try_normalize()
            .filter(|v| v.is_normalized())
            .ok_or("变形轴无效，请选择有效方向")?;
        Ok(Self {
            kind,
            axis,
            amount: data[4],
            core: data[5],
            refine: data[6] == 1.,
        })
    }
}

#[derive(Clone, Copy, Default)]
struct Motion {
    translation: DVec3,
    amount: f64,
}

pub(super) struct Stroke {
    solver: Arap,
    workspace: Workspace,
    targets: Vec<DVec3>,
    ids: Vec<u32>,
    rest: Vec<DVec3>,
    influence: Vec<f64>,
    handles: Vec<bool>,
    center: DVec3,
    start: Command,
    radius: f64,
    accepted: Motion,
    trial: Motion,
}

type Moves = Vec<(u32, DVec3, DVec3)>;

impl Surface {
    pub(in crate::api) fn end_deformation(&mut self) {
        self.deformation = None;
        self.pull = None;
        self.relief.clear();
    }

    pub(in crate::api) fn propose_edit(
        &mut self,
        mesh: &TriMesh,
        stamp: Stamp,
        active: bool,
    ) -> Result<Moves, String> {
        // A pointer gesture has a stable reference surface. Preserve the
        // independent, single-stamp API for clients without stroke boundaries.
        if active && matches!(stamp.mode, 1 | 2) && stamp.profile.deform.is_none() {
            self.deformation = None;
            self.pull = None;
            return Ok(self.relief_moves(mesh, &stamp));
        }
        self.relief.clear();
        let Some(command) = stamp.profile.deform else {
            if stamp.mode == 6 {
                self.deformation = None;
                return Ok(self.radial_pull(mesh, &stamp, active));
            }
            self.end_deformation();
            return Ok(self.proposals(mesh, stamp));
        };
        if stamp.mode != 0 {
            return Err("保形变形仅适用于局部拖动".into());
        }
        self.pull = None;
        if !active || self.deformation.is_none() {
            let session = Stroke::build(self, mesh, &stamp, command)?;
            self.deformation = Some(session);
        }
        self.deformation
            .as_mut()
            .unwrap()
            .propose(mesh, stamp, command)
    }
}

impl Stroke {
    fn build(
        surface: &mut Surface,
        mesh: &TriMesh,
        stamp: &Stamp,
        command: Command,
    ) -> Result<Self, String> {
        let (center, normal) = surface
            .select(mesh, stamp)
            .ok_or("命中内冠或受保护的接缝，请改选外表面")?;
        let region = &surface.walk.reached;
        if region.is_empty() {
            return Err("变形范围内没有可编辑顶点，请增大半径或远离边缘线".into());
        }
        if region.len() > 16000 {
            return Err("保形变形区域超过 16000 个顶点，请缩小半径".into());
        }

        // All triangles incident to the geodesic disk are needed to obtain
        // both cotangents of every free edge. Append a Dirichlet halo.
        let mut ids: Vec<_> = region.iter().map(|&i| i as u32).collect();
        ids.sort_unstable();
        let movable = ids.len();
        let incident = surface.incident(ids.iter().copied());
        let mut remap: HashMap<_, _> = ids.iter().enumerate().map(|(i, &v)| (v, i)).collect();
        let faces: Vec<_> = incident
            .into_iter()
            .map(|f| {
                mesh.triangles[f as usize].map(|v| {
                    *remap.entry(v).or_insert_with(|| {
                        ids.push(v);
                        ids.len() - 1
                    })
                })
            })
            .collect();
        let rest: Vec<_> = ids.iter().map(|&v| mesh.positions[v as usize]).collect();
        let mut mobility = vec![0.; ids.len()];
        let mut handles = vec![false; ids.len()];
        let mut influence = vec![0.; ids.len()];
        let inner = stamp.radius * command.core;
        let translating = matches!(command.kind, Kind::Translate | Kind::Occlusal);
        let mut radial = Vec::new();
        if translating {
            // Exactly one fit per drag. Fit control points on this connected
            // geodesic patch before the clearance walk overwrites distances.
            radial.extend(ids[..movable].iter().map(|&i| (i, 1.)));
            let field = Field::fit_core(
                mesh,
                &radial,
                &surface.walk,
                center,
                normal,
                stamp.radius,
                command.core,
            );
            field.lift(mesh, &mut radial, center, stamp.radius);
        }
        let mut guards = Vec::new();
        let mut closest = None;
        let mut nearest = f64::INFINITY;
        for (i, &v) in ids[..movable].iter().enumerate() {
            let k = v as usize;
            let d = surface.walk.distance[k];
            let angle = facing(&surface.normals, k, normal);
            let mut anatomical = surface.base_mask[k] * smooth(2. * angle);
            if let Some((seed, protection)) = surface.landmarks[k] {
                // A cusp explicitly grabbed by its tip moves as a unit.
                // Keep neighbouring tips and fossae attached to their rest positions.
                let away = smooth((surface.walk.distance[seed] - 0.15) / 0.5);
                anatomical *= 1. - protection * away;
            }
            if anatomical < 0.5 {
                guards.push((k, 0.));
            }
            // A soft user mask scales the handle displacement. Treating
            // it as an anatomical guard would remove every handle in a
            // uniformly painted area, even at only 1% protection.
            let weight = anatomical * (surface.mask[k] / surface.base_mask[k]);
            if weight <= 1e-5 {
                continue;
            }
            let t = ((d - inner) / (stamp.radius - inner)).clamp(0., 1.);
            mobility[i] = weight * smooth((1. - t) / 0.24);
            handles[i] = d <= inner && anatomical >= 0.99;
            let envelope = 1. - smooth(t);
            // Match the rigid core and the geodesic rim with zero end slope,
            // even where Euclidean proximity across a fold is misleading.
            // Let the sampled RBF field shape the middle of the transition.
            let gain = if translating {
                let blend = (4. * t * (1. - t)).powi(2);
                envelope + blend * (radial[i].1 - envelope)
            } else {
                envelope
            };
            influence[i] = weight * gain;
            if anatomical >= 0.99 && d < nearest {
                nearest = d;
                closest = Some(i);
            }
        }
        // An almost vertical crease may contain edges only a few microns
        // long. Do not prescribe a rigid motion immediately beside a fixed
        // or heavily restrained point. Erode the handle on the surface,
        // keeping a free strip on our side of the crease. No anchor moves.
        let clearance = (0.22 * stamp.radius).min(0.18);
        for &v in &ids[movable..] {
            let k = v as usize;
            if surface.mask[k] == 0. || facing(&surface.normals, k, normal) <= 0. {
                guards.push((k, 0.));
            }
        }
        if !guards.is_empty() {
            surface
                .walk
                .run(mesh, &surface.adjacency, guards, clearance, |i| {
                    remap.contains_key(&(i as u32))
                });
            for i in 0..movable {
                let d = surface.walk.distance[ids[i] as usize];
                if d < clearance {
                    handles[i] = false;
                    let blend = smooth(d / clearance);
                    influence[i] *= blend;
                    mobility[i] = mobility[i].min(blend);
                }
            }
        }
        if !handles.iter().any(|&v| v) {
            let id = closest
                .filter(|&i| nearest < stamp.radius * 0.8 && mobility[i] >= 0.99)
                .ok_or("移动区受保护或过小，请调整中心或半径")?;
            handles[id] = true;
        }
        if matches!(command.kind, Kind::Scale | Kind::Rotate)
            && handles.iter().filter(|&&v| v).count() < 2
        {
            return Err("旋转或缩放需要多个移动顶点，请扩大移动区".into());
        }
        if !mobility.contains(&0.) {
            return Err("变形范围覆盖整个表面，缺少固定区，请缩小半径".into());
        }
        for i in 0..ids.len() {
            if handles[i] {
                let k = ids[i] as usize;
                influence[i] = surface.mask[k] / surface.base_mask[k];
            }
        }
        // Normalize in mm by transition width, not vertex count. A small
        // patch gets a bounded guide so the cotangent term can still relax it.
        let stiffness = if translating {
            2. / (stamp.radius - inner).max(0.35).powi(2)
        } else {
            0.
        };
        let solver = Arap::guided(rest.clone(), &faces, &mobility, &handles, stiffness)?;
        Ok(Self {
            solver,
            workspace: Workspace::default(),
            targets: rest.clone(),
            ids,
            rest,
            influence,
            handles,
            center,
            start: command,
            radius: stamp.radius,
            accepted: Motion::default(),
            trial: Motion::default(),
        })
    }

    fn propose(&mut self, mesh: &TriMesh, stamp: Stamp, cmd: Command) -> Result<Moves, String> {
        if self.start.kind != cmd.kind
            || self.start.axis.distance(cmd.axis) > 1e-8
            || self.start.core != cmd.core
            || self.radius != stamp.radius
        {
            return Err("变形过程中参数已改变，请松开后重新拖动".into());
        }
        let mut motion = self.accepted;
        match cmd.kind {
            Kind::Translate => motion.translation += stamp.delta * stamp.strength,
            Kind::Occlusal => motion.translation += cmd.axis * (cmd.amount * stamp.strength),
            _ => motion.amount += cmd.amount * stamp.strength,
        }
        if motion.translation.length() > 4.
            || (cmd.kind == Kind::Rotate && motion.amount.abs() > std::f64::consts::FRAC_PI_3)
            || (cmd.kind == Kind::Scale && !(0.5..=1.7).contains(&motion.amount.exp()))
        {
            return Err("局部变形过大，请减小移动量、角度或缩放比例".into());
        }
        let rotation = if cmd.kind == Kind::Rotate {
            DQuat::from_axis_angle(cmd.axis, motion.amount)
        } else {
            DQuat::IDENTITY
        };
        let scale = if cmd.kind == Kind::Scale {
            motion.amount.exp()
        } else {
            1.
        };
        let translating = matches!(cmd.kind, Kind::Translate | Kind::Occlusal);
        for ((q, &p), &a) in self.targets.iter_mut().zip(&self.rest).zip(&self.influence) {
            *q = if translating {
                p + motion.translation * a
            } else {
                p.lerp(self.center + rotation * ((p - self.center) * scale), a)
            };
        }
        let iterations = if cmd.refine {
            10
        } else if translating {
            2
        } else {
            3
        };
        self.solver
            .solve_in(&self.targets, iterations, &mut self.workspace)?;
        let mut moves = Vec::with_capacity(self.ids.len());
        for (i, (&v, &q)) in self.ids.iter().zip(&self.workspace.x).enumerate() {
            let p = mesh.positions[v as usize];
            if !q.is_finite() || (self.handles[i] && q.distance(self.targets[i]) > 1e-6) {
                return Err("局部变形求解失败，请调整范围".into());
            }
            if p.distance(q) > 1e-7 {
                moves.push((v, p, q));
            }
        }
        self.trial = motion;
        Ok(moves)
    }

    // Only advance the cumulative transformation after the actual surface
    // passes the same wall, fold and BVH checks as a normal sculpt stroke.
    pub(super) fn accept(&mut self) {
        self.accepted = self.trial;
    }
}

#[cfg(test)]
mod tests {
    use super::super::Profile;
    use super::*;

    #[test]
    #[ignore = "release microbenchmark; excludes wall and intersection checks"]
    fn local_pull_timings() {
        use std::{hint::black_box, time::Instant};
        for (cols, bands) in [(250, 200), (400, 250), (500, 500)] {
            let mut mesh = TriMesh::uv_sphere(5., cols, bands + 1);
            for p in &mut mesh.positions {
                p.y *= 0.9;
                p.z = 0.8 * p.z + 0.23 * (p.x * 1.6).cos() * (p.y * 1.3).sin();
            }
            let mut surface = Surface::new(&mesh, 0, &[], &[]);
            let stamp = |refine| Stamp {
                profile: Profile::parse(&[0.5, 0., 0., 0., 0., 1., 0., 0.32, refine]).unwrap(),
                mode: 0,
                hit: DVec3::X * 5.,
                delta: DVec3::new(0.06, 0.01, 0.),
                radius: 1.6,
                strength: 0.6,
            };
            for (name, fresh, refine) in [
                ("build+preview", true, 0.),
                ("reuse", false, 0.),
                ("final", false, 1.),
            ] {
                let mut samples = [0.; 20];
                for i in 0..22 {
                    if fresh {
                        surface.end_deformation();
                    }
                    let start = Instant::now();
                    black_box(surface.propose_edit(&mesh, stamp(refine), true).unwrap());
                    if i >= 2 {
                        samples[i - 2] = start.elapsed().as_secs_f64() * 1000.;
                    }
                }
                samples.sort_by(f64::total_cmp);
                println!(
                    "{} faces {name}: {:.3} / {:.3} ms",
                    mesh.triangle_count(),
                    samples.iter().sum::<f64>() / 20.,
                    samples[18]
                );
            }
        }
    }

    #[test]
    fn imported_tip_drag_keeps_sliver_triangles_oriented_during_preview() {
        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/crown-16.stl"
        ))
        .unwrap();
        let mut mesh = dentcraft_io::read_stl(&bytes).unwrap();
        let mut surface = Surface::new(&mesh, 0, &[], &[]);
        let original = mesh.clone();
        let v = mesh.triangles[51373][1] as usize;
        // Recorded Edge ray on the public FDI 16 fixture. Four 0.05 mm
        // samples used to flip four faces at the edge of the handle.
        let stamp = || Stamp {
            profile: Profile::parse(&[
                0.55,
                1.,
                51373.,
                0.000002101370152440829,
                0.9999950132592478,
                0.000002885370599740343,
                0.,
                0.,
                0.,
                -1.,
                0.,
                0.32,
                0.,
            ])
            .unwrap(),
            mode: 0,
            hit: original.positions[v],
            delta: DVec3::new(-0.047308146406848106, 0.016184538384229064, 0.),
            radius: 1.6,
            strength: 0.6,
        };
        for step in 1..=5 {
            let mut sample = stamp();
            if step == 5 {
                sample.delta = DVec3::ZERO;
                sample.profile.deform.as_mut().unwrap().refine = true;
            }
            let moves = surface.propose_edit(&mesh, sample, true).unwrap();
            surface.apply_checked(&mut mesh, &moves).unwrap();
            let target =
                original.positions[v] + stamp().delta * stamp().strength * step.min(4) as f64;
            assert!(
                mesh.positions[v].distance(target) < 1e-8,
                "step {step} error {}",
                mesh.positions[v].distance(target)
            );
        }
    }

    #[test]
    fn drag_retains_local_system_until_release_and_rejects_axis_changes() {
        let mut mesh = TriMesh::uv_sphere(4., 64, 32);
        let mut surface = Surface::new(&mesh, 0, &[], &[]);
        let hit = mesh.positions[0];
        let stamp = |axis_x| Stamp {
            profile: Profile::parse(&[0.5, 0., 0., axis_x, 0., 1., 0., 0.32, 0.]).unwrap(),
            mode: 0,
            hit,
            delta: DVec3::Z * 0.02,
            radius: 1.6,
            strength: 1.,
        };
        let first = surface.propose_edit(&mesh, stamp(0.), true).unwrap();
        surface.apply_checked(&mut mesh, &first).unwrap();
        let initial_system = surface.deformation.as_ref().unwrap().ids.as_ptr();
        assert!(surface.propose_edit(&mesh, stamp(1.), true).is_err());
        let next = surface.propose_edit(&mesh, stamp(0.), true).unwrap();
        surface.apply_checked(&mut mesh, &next).unwrap();
        let session = surface.deformation.as_ref().unwrap();
        assert_eq!(session.ids.as_ptr(), initial_system);
        assert!(session.rest.contains(&hit));
        assert!(mesh.positions[0].distance(hit + 0.04 * DVec3::Z) < 1e-10);
        surface.end_deformation();
        assert!(surface.deformation.is_none());
    }
}
