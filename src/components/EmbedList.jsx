import React, { useEffect, useRef } from 'react';
import { Avatar } from './MemberCard';

// The embedded globe has no team panel, so this list reaches every member without the globe
function EmbedList({ members, open, onOpen, onSelect }) {
  const buttonRef = useRef(null);
  const listRef = useRef(null);
  const wasOpen = useRef(false);

  // Keyboard focus moves into the list as it opens and back to its button as it closes.
  // Choosing a member also closes it, and from there focus goes on to the member's card.
  useEffect(() => {
    if (open) listRef.current?.focus({ preventScroll: true });
    else if (wasOpen.current) buttonRef.current?.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [open]);

  const sorted = [...members].sort((a, b) => (a.name || '').localeCompare(b.name || ''));

  return (
    <div className="embed-list">
      <button
        ref={buttonRef}
        className="pill-button"
        aria-expanded={open}
        aria-controls={open ? 'embed-members' : undefined}
        onClick={() => onOpen(!open)}
      >
        {open ? 'Close list' : 'Member list'}
      </button>
      {open && (
        <div className="embed-list-body" id="embed-members" ref={listRef} role="region" aria-label="Member list" tabIndex={-1}>
          <ul>
            {sorted.map(member => (
              <li key={member.id}>
                <button className="roster-row" onClick={() => onSelect(member.id)}>
                  <Avatar member={member} />
                  <span className="roster-text">
                    <span className="roster-name">{member.name}</span>
                    <span className="roster-meta">{[member.title, member.location].filter(Boolean).join(' · ')}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default EmbedList;
