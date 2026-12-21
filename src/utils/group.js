// Gathers crowded points into groups. Each group forms around the point with the most company within
// `reach`, measured straight through the unit sphere, and only takes points from that point's own
// country. A member with a photo leads the group when there is one. Fewer than `least` points together stay single. The point named `apart` never joins one.
// Returns [{ lead, members, center }], where a single point is a group of one.
export function groupNearby(points, reach, apart, least = 3) {
  const near = (a, b) =>
    a.country === b.country && Math.hypot(a.home.x - b.home.x, a.home.y - b.home.y, a.home.z - b.home.z) < reach;

  const open = points.filter(point => point.id !== apart);
  const company = new Map(open.map(point => [point, open.filter(other => near(point, other)).length]));
  const taken = new Set();
  const groups = points.filter(point => point.id === apart).map(single);

  // Sorting keeps the given order among equals, so the same points always group the same way
  for (const lead of [...open].sort((a, b) => company.get(b) - company.get(a))) {
    if (taken.has(lead)) continue;
    const members = open.filter(point => !taken.has(point) && near(lead, point));
    if (members.length < least) {
      taken.add(lead);
      groups.push(single(lead));
      continue;
    }
    members.forEach(point => taken.add(point));
    groups.push({ lead: members.find(point => point.photo) || lead, members, center: middle(members) });
  }
  return groups;
}

const single = point => ({ lead: point, members: [point], center: point.home });

function middle(points) {
  const sum = { x: 0, y: 0, z: 0 };
  for (const { home } of points) {
    sum.x += home.x;
    sum.y += home.y;
    sum.z += home.z;
  }
  const length = Math.hypot(sum.x, sum.y, sum.z);
  return { x: sum.x / length, y: sum.y / length, z: sum.z / length };
}
