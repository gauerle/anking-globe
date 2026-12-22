import React, { useState } from 'react';
import { getImageUrl } from '../utils/api';
import { initials, placeOf } from '../utils/stats';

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

function MemberCard({ member, onClose }) {
  return (
    <div className="member-card-body">
      <Avatar member={member} size="large" />
      <div>
        <p className="member-name">{member.name}</p>
        {member.title && <p className="member-title">{member.title}</p>}
        {member.university && <p className="member-meta">{member.university}</p>}
        <p className="member-meta">{placeOf(member)}</p>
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
