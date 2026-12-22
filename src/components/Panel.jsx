import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Avatar } from './MemberCard';
import { countryOf, stageOf, tally, STAGES, teamLabel } from '../utils/stats';

const STAGE_COLORS = {
  Students: 'var(--blue)',
  Residents: 'var(--ink)',
  Graduates: 'var(--gold)',
  Other: 'var(--slate)',
};

function Panel({
  members,
  groups,
  teamId,
  onTeam,
  country,
  onCountry,
  query,
  onQuery,
  selectedId,
  onSelect,
  totalCount,
  loading,
  error,
  onRetry,
  onManage,
  onClose,
}) {
  const countries = useMemo(() => tally(members, countryOf), [members]);
  const stages = useMemo(() => {
    const counts = new Map(tally(members, member => stageOf(member.title)));
    return STAGES.map(stage => [stage, counts.get(stage) || 0]).filter(([, count]) => count > 0);
  }, [members]);

  const roster = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return members
      .filter(member => !country || countryOf(member) === country)
      .filter(member =>
        !needle ||
        [member.name, member.title, member.university, member.location].some(field =>
          field?.toLowerCase().includes(needle)
        )
      )
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  }, [members, country, query]);

  const mostMembers = countries[0]?.[1] || 1;

  const [view, setView] = useState('people');
  const peopleTab = useRef(null);
  const scroller = useRef(null);

  // A view, a country or a team starts at the top of its list
  useEffect(() => {
    scroller.current.scrollTop = 0;
    // On phones the whole page scrolls; it goes back only as far as the pinned heading
    const { top } = scroller.current.getBoundingClientRect();
    if (top < 0) window.scrollBy(0, top);
  }, [view, country, teamId]);

  // Choosing a country turns to the people in it. The row that was pressed goes away with
  // its view, so keyboard focus moves on to the view's own button.
  const chooseCountry = name => {
    onCountry(name);
    if (!name) return;
    setView('people');
    peopleTab.current?.focus({ preventScroll: true });
  };

  return (
    <aside className="panel">
      <div className="panel-scroll" ref={scroller}>
        <header className="panel-head">
          <div className="panel-title">
            <h1>The AnKing team</h1>
            <button className="round-button" onClick={onClose} aria-label="Close the team panel" title="Close">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
          {!loading && !error && (
            <>
              <input
                className="search"
                type="search"
                placeholder="Search by name, school or city"
                aria-label="Search the roster"
                value={query}
                onChange={event => {
                  onQuery(event.target.value);
                  setView('people');
                }}
              />
              {groups.length > 0 && (
                <div className="chips" role="group" aria-label="Team">
                  <button className="chip" aria-pressed={teamId === 'all'} onClick={() => onTeam('all')}>
                    Everyone<span className="chip-count">{totalCount}</span>
                  </button>
                  {groups.map(group => (
                    <button
                      key={group.id}
                      className="chip"
                      aria-pressed={teamId === group.id}
                      onClick={() => onTeam(group.id)}
                    >
                      {teamLabel(group.name)}
                      <span className="chip-count">{group.count}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="views" role="group" aria-label="Show">
                <button className="view" ref={peopleTab} aria-pressed={view === 'people'} onClick={() => setView('people')}>
                  People
                </button>
                <button className="view" aria-pressed={view === 'numbers'} onClick={() => setView('numbers')}>
                  Countries and stats
                </button>
              </div>
            </>
          )}
        </header>

        {error && (
          <div className="notice" role="alert">
            <p>The roster did not load.</p>
            <button onClick={onRetry}>Try again</button>
          </div>
        )}

        {loading && !error && (
          <div aria-busy="true" aria-label="Loading the roster">
            <div className="skeleton" style={{ height: 74, marginTop: 24 }} />
            <div className="skeleton" style={{ height: 120, marginTop: 28 }} />
            <div className="skeleton" style={{ height: 240, marginTop: 28 }} />
          </div>
        )}

        {!loading && !error && view === 'people' && (
          <>
            {country && (
              <p className="filtered">
                <span>
                  {roster.length} {roster.length === 1 ? 'person' : 'people'} in {country}
                </span>
                <button className="text-button" onClick={() => onCountry(null)}>
                  Show all
                </button>
              </p>
            )}
            {roster.length === 0 ? (
              <p className="empty">Nobody matches that search.</p>
            ) : (
              <ul className="roster-list" aria-label="Roster">
                {roster.map(member => (
                  <li key={member.id}>
                    <button
                      className="roster-row"
                      aria-current={member.id === selectedId}
                      onClick={() => onSelect(member.id)}
                    >
                      <Avatar member={member} />
                      <span className="roster-text">
                        <span className="roster-name">{member.name}</span>
                        <span className="roster-meta">
                          {[member.title, member.university].filter(Boolean).join(', ')}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {!loading && !error && view === 'numbers' && (
          <>
            <dl className="stats">
              <div className="stat">
                <dd className="stat-value">{members.length}</dd>
                <dt className="stat-label">Members</dt>
              </div>
              <div className="stat">
                <dd className="stat-value">{countries.length}</dd>
                <dt className="stat-label">Countries</dt>
              </div>
              <div className="stat">
                <dd className="stat-value">{groups.length}</dd>
                <dt className="stat-label">Teams</dt>
              </div>
            </dl>

            <section className="block">
              <h2 className="block-title">Training stage</h2>
              <div className="stage-bar" role="img" aria-label={stages.map(([s, n]) => `${n} ${s}`).join(', ')}>
                {stages.map(([stage, count]) => (
                  <span
                    key={stage}
                    className="stage-segment"
                    style={{ flex: count, background: STAGE_COLORS[stage] }}
                  />
                ))}
              </div>
              <ul className="stage-legend">
                {stages.map(([stage, count]) => (
                  <li key={stage}>
                    <span className="stage-swatch" style={{ background: STAGE_COLORS[stage] }} />
                    <strong>{count}</strong> {stage}
                  </li>
                ))}
              </ul>
            </section>

            <section className="block">
              <h2 className="block-title">
                Countries
                {country && (
                  <button className="text-button block-note" onClick={() => onCountry(null)}>
                    Show all
                  </button>
                )}
              </h2>
              <ul className="country-list">
                {countries.map(([name, count]) => (
                  <li key={name}>
                    <button
                      className="country-row"
                      aria-pressed={country === name}
                      onClick={() => chooseCountry(country === name ? null : name)}
                    >
                      <span className="country-name">{name}</span>
                      <span className="country-bar" style={{ width: `${(count / mostMembers) * 100}%` }} />
                      <span className="country-count">{count}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </div>

      <footer className="panel-footer">
        <button className="text-button" onClick={onManage}>
          Manage members
        </button>
      </footer>
    </aside>
  );
}

export default Panel;
