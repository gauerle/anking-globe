// Nudges crowded points on a unit sphere apart until each pair is `gap` apart, measured straight
// through the sphere. Every run starts again from each point's `home` and writes the result to
// its `normal`, so the same gap always gives the same places. No point strays further than
// `leash` from its home.
export function nudgeApart(points, gap, leash) {
  for (const point of points) set(point.normal, point.home.x, point.home.y, point.home.z);

  for (let round = 0; round < 16; round++) {
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const a = points[i].normal;
        const b = points[j].normal;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dz = b.z - a.z;
        let apart = Math.hypot(dx, dy, dz);
        if (apart >= gap) continue;

        // Points on the very same spot part in a direction of their own
        if (apart < 1e-6) {
          dx = Math.cos(i * 2.4);
          dy = Math.sin(i * 2.4);
          dz = Math.cos(i * 1.3);
          apart = Math.hypot(dx, dy, dz);
        }

        const push = (gap - apart) / apart / 2;
        set(a, a.x - dx * push, a.y - dy * push, a.z - dz * push);
        set(b, b.x + dx * push, b.y + dy * push, b.z + dz * push);
      }
    }

    for (const { normal, home } of points) {
      const strayed = Math.hypot(normal.x - home.x, normal.y - home.y, normal.z - home.z);
      if (strayed > leash) {
        const back = leash / strayed;
        set(normal, home.x + (normal.x - home.x) * back, home.y + (normal.y - home.y) * back, home.z + (normal.z - home.z) * back);
      }
    }
  }
}

// Writes a point back onto the unit sphere
function set(target, x, y, z) {
  const length = Math.hypot(x, y, z);
  target.x = x / length;
  target.y = y / length;
  target.z = z / length;
}
