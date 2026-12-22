import React, { useEffect, useId, useRef, useState } from 'react';
import { getImageUrl } from '../utils/api';
import { initials } from '../utils/stats';
import CopyLink from './CopyLink';

export function Avatar({ member, size = '' }) {
  const [status, setStatus] = useState('loading');
  const src = getImageUrl(member.image);

  return (
    <span className={`avatar ${size}`} aria-hidden="true">
      {initials(member.name)}
      {src && status !== 'failed' && (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          className={status}
          onLoad={() => setStatus('loaded')}
          onError={() => setStatus('failed')}
        />
      )}
    </span>
  );
}

function MemberCard({ member, url, onClose }) {
  const id = useId();
  const ref = useRef(null);

  // Keyboard focus moves to the card. While its place on the globe is still hidden this does nothing,
  // and Globe does it once the card shows.
  useEffect(() => ref.current.focus({ preventScroll: true }), []);

  return (
    <div ref={ref} className="member-card-body" role="dialog" aria-labelledby={`${id}-name`} aria-describedby={`${id}-details`} tabIndex={-1}>
      <Avatar member={member} size="large" />
      <div>
        <p className="member-name" id={`${id}-name`}>{member.name}</p>
        <div id={`${id}-details`}>
          {member.title && <p className="member-title">{member.title}</p>}
          {member.university && <p className="member-meta">{member.university}</p>}
          <p className="member-meta">{member.location}</p>
        </div>
        {url && <CopyLink url={url} />}
      </div>
      <button className="member-close" onClick={onClose} aria-label="Close">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}

export default MemberCard;
