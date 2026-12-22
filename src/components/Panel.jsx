import React, { useMemo, useState } from 'react';
import { Avatar } from './MemberCard';
import CopyLink from './CopyLink';
import { countryOf, stageOf, tally, STAGES, teamLabel } from '../utils/stats';
import { byName, matchesSearch } from '../utils/search';
import { ANKING_URL, JOIN_URL } from '../utils/links';

const TOP_COUNTRIES = 5;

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
  teamUrl,
  countryUrl,
  query,
  onQuery,
  selectedId,
  onSelect,
  totalCount,
  loading,
  error,
  onRetry,
  groupsError,
  onRetryGroups,
  onManage,
  onClose,
}) {
  const countries = useMemo(() => tally(members, countryOf), [members]);
  const stages = useMemo(() => {
    const counts = new Map(tally(members, member => stageOf(member.title)));
    return STAGES.map(stage => [stage, counts.get(stage) || 0]).filter(([, count]) => count > 0);
  }, [members]);

  const roster = useMemo(() => {
    return members
      .filter(member => (!country || countryOf(member) === country) && matchesSearch(member, query))
      .sort(byName);
  }, [members, country, query]);

  // An empty roster says which choices emptied it
  const teamsFailed = Boolean(groupsError) && groups.length === 0;
  const teamName = teamId !== 'all' && groups.find(group => group.id === teamId)?.name;
  const nobody = [
    query.trim() ? `Nobody matches “${query.trim()}”` : 'Nobody here yet',
    country && ` in ${country}`,
    teamName && ` on ${teamLabel(teamName)}`,
  ].filter(Boolean).join('') + '.';

  const mostMembers = countries[0]?.[1] || 1;

  const [allCountries, setAllCountries] = useState(false);
  const shownCountries = allCountries ? countries : countries.slice(0, TOP_COUNTRIES);
  const hiddenCountries = countries.length - shownCountries.length;

  return (
    <aside className="panel">
      <div className="panel-scroll">
        <header className="intro">
          <div className="panel-head">
            <h1>The AnKing team</h1>
            <button className="round-button" onClick={onClose} aria-label="Close the team panel" title="Close">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
          <p>Pick a name or a country to find them on the globe.</p>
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

        {!loading && !error && (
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
              {!teamsFailed && (
                <div className="stat">
                  <dd className="stat-value">{groups.length}</dd>
                  <dt className="stat-label">Teams</dt>
                </div>
              )}
            </dl>

            {teamsFailed && (
              <div className="notice" role="alert">
                <p>The teams did not load.</p>
                <button onClick={onRetryGroups}>Try again</button>
              </div>
            )}

            {groups.length > 0 && (
              <section className="block">
                <h2 className="block-title">
                  Team
                  {teamId !== 'all' && (
                    <span className="block-note">
                      <CopyLink url={teamUrl} label="Copy team link" />
                    </span>
                  )}
                </h2>
                <div className="chips">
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
              </section>
            )}

            <section className="block">
              <h2 className="block-title">
                Countries
                {country && (
                  <span className="block-note block-actions">
                    <CopyLink url={countryUrl} label="Copy country link" />
                    <button className="text-button" onClick={() => onCountry(null)}>
                      Show all
                    </button>
                  </span>
                )}
              </h2>
              <ul className="country-list">
                {shownCountries.map(([name, count]) => (
                  <li key={name}>
                    <button
                      className="country-row"
                      aria-pressed={country === name}
                      onClick={() => onCountry(country === name ? null : name)}
                    >
                      <span className="country-name">{name}</span>
                      <span className="country-bar" style={{ width: `${(count / mostMembers) * 100}%` }} />
                      <span className="country-count">{count}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {countries.length > TOP_COUNTRIES && (
                <button className="text-button" onClick={() => setAllCountries(all => !all)}>
                  {allCountries ? 'Show fewer' : `Show ${hiddenCountries} more`}
                </button>
              )}
            </section>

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
                Roster
                <span className="block-note">
                  {roster.length} {country ? `in ${country}` : roster.length === 1 ? 'person' : 'people'}
                </span>
              </h2>
              <input
                className="search"
                type="search"
                placeholder="Search by name, school or city"
                aria-label="Search the roster"
                value={query}
                onChange={event => onQuery(event.target.value)}
              />
              {/* Always present, so screen readers announce the result as it changes */}
              <p className={roster.length === 0 ? 'empty' : 'sr-only'}>
                <span role="status">
                  {roster.length === 0
                    ? nobody
                    : query.trim() && `${roster.length} ${roster.length === 1 ? 'person matches' : 'people match'}`}
                </span>{' '}
                {roster.length === 0 && query.trim() && (country || teamName) && (
                  <button className="text-button" onClick={() => onTeam('all')}>
                    Search everyone
                  </button>
                )}
              </p>
              {roster.length > 0 && (
                <ul className="roster-list">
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
                            {[member.title, member.university].filter(Boolean).join(' · ')}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>

      <footer className="panel-footer">
        <a className="text-button" href={ANKING_URL} target="_blank" rel="noopener noreferrer">
          AnKing website
        </a>
        {JOIN_URL && (
          <a className="text-button" href={JOIN_URL} target="_blank" rel="noopener noreferrer">
            Join the team
          </a>
        )}
        <button className="text-button" onClick={onManage}>
          Manage members
        </button>
      </footer>
    </aside>
  );
}

export default Panel;
