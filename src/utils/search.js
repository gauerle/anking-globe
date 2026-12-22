// Whether a member matches what was typed into a search box. An empty search matches everyone.
export function matchesSearch(member, query) {
  const needle = query.trim().toLowerCase();
  return !needle || [member.name, member.title, member.university, member.location].some(field => field?.toLowerCase().includes(needle));
}

export const byName = (a, b) => (a.name || '').localeCompare(b.name || '');
