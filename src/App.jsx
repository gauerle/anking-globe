import React, { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react';
import Panel from './components/Panel';
import MemberCard from './components/MemberCard';
import { useCards } from './hooks/useCards';
import { useGroups } from './hooks/useGroups';
import { countryOf, centroid, teamLabel } from './utils/stats';
import { ANKING_URL, readView, viewSearch } from './utils/links';

// A new deploy removes the old build's files; reload to pick up the new one
const reloadOnMissing = load => () =>
  load().catch(() => {
    window.location.reload();
    return new Promise(() => {});
  });

// three.js is most of the code, so the globe arrives on its own while the rest of the page shows.
// The build preloads its file alongside the main one (see vite.config.js).
const Globe = lazy(reloadOnMissing(() => import('./components/Globe')));

// The admin page pulls in Firebase, so it loads only when opened
const AdminPage = lazy(reloadOnMissing(() => import('./components/AdminPage')));


const params = new URLSearchParams(window.location.search);

// GitHub Pages cannot send frame-blocking headers, so the app checks for itself.
// Inside another site's frame the admin page never shows, which stops clickjacking of its buttons.
const FRAMED = (() => {
  try {
    return window.top !== window.self;
  } catch {
    return true;
  }
})();
const IS_EMBED = params.get('embed') === 'true';
// The member, team or country the address links to
const LINKED = readView(window.location.search);
const THEME_KEY = 'anking-globe-theme';

// Storage can be blocked inside an embed, so the saved theme is optional
function savedTheme() {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
}

const TOUCH = window.matchMedia('(pointer: coarse)').matches;

const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const BASE = import.meta.env.BASE_URL;

// The full address of a view, for sharing
const viewUrl = view => window.location.origin + BASE + viewSearch(view);

// The sentence shown for each kind of notice. Text from the URL itself is never shown.
const NOTICES = {
  success: 'Request handled.',
  info: 'This request was already handled.',
  error: 'That link did not work.',
};

// Reads a one-time notice from the URL, e.g. #notification=success
function readNotice() {
  const source = window.location.hash.length > 1 ? window.location.hash.slice(1) : window.location.search;
  const type = new URLSearchParams(source).get('notification');
  return NOTICES[type] ? { type, message: NOTICES[type] } : null;
}

// On phones the panel covers the globe once scrolled, so bring the globe back into view
function showGlobe() {
  if (window.matchMedia('(max-width: 860px)').matches) {
    window.scrollTo(0, 0);
  }
}

function App() {
  const [page, setPage] = useState('globe');
  const { cards, loading, error, refetch } = useCards();
  const { groups, refetch: refetchGroups } = useGroups();

  const [teamId, setTeamId] = useState(LINKED.team);
  const [pickedCountry, setCountry] = useState(LINKED.country);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(LINKED.member);
  const [autoRotate, setAutoRotate] = useState(!REDUCED_MOTION);
  const [focus, setFocus] = useState(null);
  const [notice, setNotice] = useState(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [theme, setTheme] = useState(() =>
    (params.get('theme') || savedTheme()) === 'dark' ? 'dark' : 'light'
  );

  // The admin page keeps the light look
  useEffect(() => {
    document.documentElement.dataset.theme = page === 'admin' ? 'light' : theme;
  }, [theme, page]);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    const root = document.documentElement;
    root.classList.add('theming');
    setTimeout(() => root.classList.remove('theming'), 400);
    setTheme(next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // The choice lasts for this visit only
    }
  };


  // Teams with their live member counts; ids of deleted members are ignored
  const teams = useMemo(() => {
    const ids = new Set(cards.map(card => card.id));
    return groups.map(group => ({
      ...group,
      count: (group.memberIds || []).filter(id => ids.has(id)).length,
    }));
  }, [cards, groups]);

  const team = teams.find(group => group.id === teamId);

  const members = useMemo(() => {
    if (!team) return cards;
    const ids = new Set(team.memberIds || []);
    return cards.filter(card => ids.has(card.id));
  }, [cards, team]);

  const countryCount = useMemo(() => new Set(members.map(countryOf).filter(Boolean)).size, [members]);
  const selected = members.find(member => member.id === selectedId) || null;
  // A link can name a country nobody is in any more
  const country = members.some(member => countryOf(member) === pickedCountry) ? pickedCountry : null;
  const teamUrl = viewUrl({ team: team ? team.id : 'all' });

  // The address follows the view, so copying it shares what is on screen
  useEffect(() => {
    if (IS_EMBED) return;
    const { pathname, search, hash } = window.location;
    const next = viewSearch({ team: teamId, country: pickedCountry, member: selectedId }, search);
    if (next !== search) window.history.replaceState(null, '', pathname + next + hash);
  }, [teamId, pickedCountry, selectedId]);

  // Opening a link turns the globe to its member or country. Choosing a team (or embedding one)
  // turns it to where that team is.
  // A spread-out team averages out near the pole, so keep the view near the equator.
  const linkedMemberLoaded = members.some(member => member.id === LINKED.member);
  useEffect(() => {
    if (selected) {
      setFocus({ lat: selected.lat, lng: selected.lng, zoom: true });
      return;
    }
    if (country) {
      setFocus(centroid(members.filter(member => countryOf(member) === country)));
      return;
    }
    if (!team || members.length === 0) return;
    const { lat, lng } = centroid(members);
    setFocus({ lat: Math.max(-30, Math.min(40, lat)), lng });
  }, [team?.id, members.length > 0, linkedMemberLoaded]);

  const selectMember = useCallback(
    id => {
      const member = members.find(m => m.id === id);
      if (!member || id === selectedId) {
        setSelectedId(null);
        return;
      }
      setSelectedId(id);
      setFocus({ lat: member.lat, lng: member.lng, zoom: true });
      showGlobe();
    },
    [members, selectedId]
  );

  const selectCountry = useCallback(
    name => {
      setCountry(name);
      setSelectedId(null);
      if (!name) return;
      setFocus(centroid(members.filter(member => countryOf(member) === name)));
      showGlobe();
    },
    [members]
  );

  const selectTeam = useCallback(id => {
    setTeamId(id);
    setCountry(null);
    setSelectedId(null);
  }, []);

  useEffect(() => {
    const onKey = event => {
      if (event.key !== 'Escape') return;
      // In the search field, Escape first clears what was typed
      if (event.target.matches?.('input[type=search]') && event.target.value) return;
      // Escape closes the member card first, then the team panel
      if (selectedId) setSelectedId(null);
      else setPanelOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId]);

  // Keyboard focus follows the panel as it opens and closes
  const panelWasOpen = useRef(false);
  useEffect(() => {
    if (panelOpen) document.querySelector('.panel-head button')?.focus({ preventScroll: true });
    else if (panelWasOpen.current) document.querySelector('.caption button')?.focus({ preventScroll: true });
    panelWasOpen.current = panelOpen;
  }, [panelOpen]);

  useEffect(() => {
    let timer;
    const check = () => {
      const found = readNotice();
      if (!found) return;
      setNotice(found);
      window.history.replaceState({}, '', BASE);
      clearTimeout(timer);
      timer = setTimeout(() => setNotice(null), 4000);
    };
    check();
    window.addEventListener('hashchange', check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('hashchange', check);
    };
  }, []);

  if (page === 'admin' && FRAMED) {
    return (
      <div className="admin-page">
        <div className="admin-auth">
          <p>To manage members, open the AnKing Globe in its own tab.</p>
          <a href={window.location.origin + BASE} target="_blank" rel="noopener noreferrer">
            Open the AnKing Globe
          </a>
        </div>
      </div>
    );
  }

  if (page === 'admin') {
    return (
      <Suspense fallback={null}>
        <AdminPage
          onBack={() => {
            setPage('globe');
            refetch();
            refetchGroups();
          }}
        />
      </Suspense>
    );
  }

  return (
    <div className={`app ${IS_EMBED ? 'embed' : ''} ${panelOpen ? 'panel-open' : ''}`}>
      {!IS_EMBED && (
        <Panel
          members={members}
          groups={teams}
          teamId={team ? teamId : 'all'}
          onTeam={selectTeam}
          country={country}
          onCountry={selectCountry}
          teamUrl={teamUrl}
          countryUrl={viewUrl({ team: team ? team.id : 'all', country })}
          query={query}
          onQuery={setQuery}
          selectedId={selected?.id}
          onSelect={selectMember}
          totalCount={cards.length}
          loading={loading}
          error={error}
          onRetry={refetch}
          onManage={() => setPage('admin')}
          onClose={() => setPanelOpen(false)}
        />
      )}

      <main className="stage">
        {!IS_EMBED && (
          <header className="topbar">
            <a className="brand-link" href={ANKING_URL} target="_blank" rel="noopener noreferrer">
              <img className="brand" src={`${BASE}anking-logo.svg`} alt="AnKing website" />
            </a>
            <div className="topbar-actions">
              <button
                className="round-button"
                onClick={toggleTheme}
                aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {theme === 'dark' ? (
                    <path d="M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z" />
                  ) : (
                    <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
                  )}
                </svg>
              </button>
            </div>
          </header>
        )}

        <div className="stage-controls">
          <button
            className="round-button"
            onClick={() => setAutoRotate(on => !on)}
            aria-pressed={autoRotate}
            aria-label="Rotate the globe"
            title={autoRotate ? 'Pause rotation' : 'Rotate the globe'}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              {autoRotate ? <path d="M6 4h4v16H6zM14 4h4v16h-4z" /> : <path d="M7 4v16l13-8z" />}
            </svg>
          </button>
        </div>

        {!IS_EMBED && (
          <div className="caption">
            <h1>{team ? teamLabel(team.name) : 'The AnKing team'}</h1>
            {error ? (
              <p role="alert">The team did not load.</p>
            ) : (
              <p>
                {loading ? (
                  'Loading the team'
                ) : country ? (
                  `${members.filter(member => countryOf(member) === country).length} of ${members.length} members in ${country}`
                ) : (
                  <>
                    {team ? `${members.length} of ${cards.length} members` : `${members.length} maintainers and illustrators`}{' '}
                    <span className="nowrap">in {countryCount} {countryCount === 1 ? 'country' : 'countries'}</span>
                  </>
                )}
              </p>
            )}
            {error ? (
              <button className="pill-button solid" onClick={refetch}>
                Try again
              </button>
            ) : (
              <button className="pill-button gold" onClick={() => setPanelOpen(true)}>
                See the team
              </button>
            )}
          </div>
        )}

        <Suspense fallback={null}>
          <Globe
            members={members}
            selectedId={selected?.id}
            onSelect={selectMember}
            autoRotate={autoRotate}
            focus={focus}
            country={country}
            theme={theme}
            embed={IS_EMBED}
          >
            {selected && <MemberCard key={selected.id} member={selected} url={IS_EMBED ? null : viewUrl({ team: 'all', member: selected.id })} onClose={() => setSelectedId(null)} />}
          </Globe>
        </Suspense>
        {IS_EMBED && (
          <p className="embed-caption">
            <img src={`${BASE}anking-icon.svg`} alt="AnKing" />
            {team ? teamLabel(team.name) : 'AnKing team'} · {members.length}
          </p>
        )}
        {IS_EMBED && (
          <a
            className="embed-open"
            href={viewUrl({ team: team ? team.id : 'all', member: selected?.id })}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open full globe
          </a>
        )}

        {!IS_EMBED && (
          <p className="hint">
            {TOUCH ? 'Drag to turn. Tap a photo to see who it is.' : 'Drag to turn. Click a photo to see who it is.'}
          </p>
        )}
      </main>

      {notice && (
        <div className="toast" role="status">
          {notice.message}
        </div>
      )}
    </div>
  );
}

export default App;
