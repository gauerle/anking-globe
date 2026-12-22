// Links to one view of the globe: a member, a team, a country, or a mix of them.
// Embeds already name their team `group`, so shared links do too.

export const ANKING_URL = 'https://www.theanking.com/';
// Where people apply to join the team. While this is empty the site shows no "Join the team" link.
export const JOIN_URL = '';

// The view a page address asks for. Ids and names are only compared with loaded data, never shown.
export function readView(search) {
  const params = new URLSearchParams(search);
  return {
    team: params.get('group') || 'all',
    country: params.get('country') || null,
    member: params.get('member') || null,
  };
}

// The address's query with the view written into it. Other settings in it, such as the theme, stay.
export function viewSearch({ team, country, member }, search = '') {
  const params = new URLSearchParams(search);
  const put = (key, value) => (value ? params.set(key, value) : params.delete(key));
  put('group', team === 'all' ? null : team);
  put('country', country);
  put('member', member);
  const query = params.toString();
  return query && `?${query}`;
}
