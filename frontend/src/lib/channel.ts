export type Point3 = [number, number, number];
export type Tilt = [number, number];
export interface ChannelPreview {
  center: Point3;
  axis: Point3;
  tilt: Tilt;
  radius: number;
  height: number;
  cut: { origin: Point3; dir: Point3; radius: number };
}

// The visible height is a handle length. The kernel cuts a through channel
// along the same line, independent of how far the handle extends.
export function makeChannel(bounds: number[], side: number, xy: Tilt | null, tilt: Tilt,
  radius: number, height: number): ChannelPreview {
  const [x, y, z, X, Y, Z] = bounds;
  const center: Point3 = [xy?.[0] ?? (x + X) / 2, xy?.[1] ?? (y + Y) / 2, (z + Z) / 2];
  const [u, v] = tilt;
  const norm = Math.hypot(u, v, 1);
  const axis: Point3 = [u / norm, v / norm, (side < 0 ? -1 : 1) / norm];
  const reach = 1 + Math.hypot(Math.max(Math.abs(x - center[0]), Math.abs(X - center[0])),
    Math.max(Math.abs(y - center[1]), Math.abs(Y - center[1])), (Z - z) / 2);
  const origin: Point3 = [center[0] + axis[0] * reach, center[1] + axis[1] * reach, center[2] + axis[2] * reach];
  const dir: Point3 = [-axis[0], -axis[1], -axis[2]];
  return { center, axis, tilt, radius, height, cut: { origin, dir, radius } };
}

export function throughPoint(channel: ChannelPreview, hit: Point3): Tilt {
  const { center, axis } = channel;
  const along = (hit[2] - center[2]) / axis[2];
  return [hit[0] - along * axis[0], hit[1] - along * axis[1]];
}
