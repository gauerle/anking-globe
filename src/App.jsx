import React, { useState, useEffect, useCallback, useMemo, lazy, Suspense } from 'react';
import Globe from './components/Globe';
import Panel from './components/Panel';
import MemberCard from './components/MemberCard';
import { useCards } from './hooks/useCards';
import { useGroups } from './hooks/useGroups';
import { countryOf, centroid } from './utils/stats';

// The admin page pulls in Firebase, so it loads only when opened
const AdminPage = lazy(() =>
  import('./components/AdminPage').catch(() => {
    // A new deploy removed this build's files; reload to pick up the new one
    window.location.reload();
    return new Promise(() => {});
  })
);

const params = new URLSearchParams(window.location.search);
const IS_EMBED = params.get('embed') === 'true';
const EMBED_GROUP = params.get('group') || 'all';
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const BASE = import.meta.env.BASE_URL;

// Reads a one-time notice from the URL, e.g. #notification=success&message=Saved
function readNotice() {
  const source = window.location.hash.length > 1 ? window.location.hash.slice(1) : window.location.search;
  const query = new URLSearchParams(source);
  const type = query.get('notification');
  const message = query.get('message');
  return type && message ? { type, message } : null;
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

  const [teamId, setTeamId] = useState(IS_EMBED ? EMBED_GROUP : 'all');
  const [country, setCountry] = useState(null);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [autoRotate, setAutoRotate] = useState(!REDUCED_MOTION);
  const [focus, setFocus] = useState(null);
  const [notice, setNotice] = useState(null);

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

  const selected = members.find(member => member.id === selectedId) || null;

  // Choosing a team (or embedding one) turns the globe to where that team is.
  // A spread-out team averages out near the pole, so keep the view near the equator.
  useEffect(() => {
    if (!team || members.length === 0) return;
    const { lat, lng } = centroid(members);
    setFocus({ lat: Math.max(-30, Math.min(40, lat)), lng });
  }, [team?.id, members.length > 0]);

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
      if (event.key === 'Escape') setSelectedId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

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
    <div className={`app ${IS_EMBED ? 'embed' : ''}`}>
      {!IS_EMBED && (
        <Panel
          members={members}
          groups={teams}
          teamId={team ? teamId : 'all'}
          onTeam={selectTeam}
          country={country}
          onCountry={selectCountry}
          query={query}
          onQuery={setQuery}
          selectedId={selected?.id}
          onSelect={selectMember}
          totalCount={cards.length}
          loading={loading}
          error={error}
          onRetry={refetch}
          onManage={() => setPage('admin')}
        />
      )}

      <main className="stage">
        <div className="stage-controls">
          <button
            className="round-button"
            onClick={() => setAutoRotate(on => !on)}
            aria-pressed={autoRotate}
            aria-label="Rotate the globe"
            title={autoRotate ? 'Pause rotation' : 'Rotate the globe'}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
              {autoRotate ? <path d="M6 4h4v16H6zM14 4h4v16h-4z" /> : <path d="M7 4v16l13-8z" />}
            </svg>
          </button>
        </div>

        <Globe
          members={members}
          selectedId={selected?.id}
          onSelect={selectMember}
          autoRotate={autoRotate}
          focus={focus}
        >
          {selected && <MemberCard key={selected.id} member={selected} onClose={() => setSelectedId(null)} />}
        </Globe>

        {IS_EMBED && (
          <p className="embed-caption">
            <img src={`${BASE}anking-icon.svg`} alt="AnKing" />
            {team ? team.name : 'AnKing team'} · {members.length}
          </p>
        )}

        {!IS_EMBED && <p className="hint">Drag to turn the globe. Scroll to zoom.</p>}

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
