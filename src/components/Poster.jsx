import React, { useEffect, useRef, useState } from 'react';
import { getImageUrl } from '../utils/api';
import { loadCountries, loadStates } from '../utils/map';
import { WIDTH, HEIGHT, drawPoster, paintPosterMap, posterText } from '../utils/poster';

const PIXELS = 2; // exports at 3840 x 2160
const BASE = import.meta.env.BASE_URL;

// Classic follows the handmade 2024 poster
const LOOKS = { light: 'Light', dark: 'Dark', classic: 'Classic' };

// The style picked last stays when another team is chosen
let lastLook;

// Photos can be 5000px wide, so decode them small
async function loadPhoto(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`Photo failed: ${res.status}`);
  const blob = await res.blob();
  try {
    return await createImageBitmap(blob, { resizeWidth: 320, resizeQuality: 'high' });
  } catch {
    return createImageBitmap(blob);
  }
}

const loadImage = src =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });

// Cut-out busts for Classic, made ahead of time by scripts/cutout.swift.
// A member without one keeps the framed photo.
async function loadCutouts(members) {
  const cutouts = new Map();
  await Promise.all(
    members.map(member =>
      loadImage(`${BASE}cutouts/${member.id}.png`).then(image => cutouts.set(member.id, image), () => {})
    )
  );
  return cutouts;
}

function Poster({ members, teamName, teams = [], teamId, onTeam, theme, edits, onClose }) {
  const rootRef = useRef(null);
  const canvasRef = useRef(null);
  const assets = useRef({ photos: new Map() });
  const text = useRef({ ...posterText(teamName), ...edits.current });
  const [title, setTitle] = useState(text.current.title);
  const [subtitle, setSubtitle] = useState(text.current.subtitle);
  const [loaded, setLoaded] = useState(0);
  const [error, setError] = useState(null);
  const [look, setLook] = useState(lastLook || theme);
  // Words typed here stay when another team is chosen
  const editText = (field, set) => event => {
    edits.current = { ...edits.current, [field]: event.target.value };
    set(event.target.value);
  };
  const [opener] = useState(() => document.activeElement);

  const withPhoto = members.filter(member => getImageUrl(member.image));

  const draw = () => {
    if (!canvasRef.current) return;
    drawPoster(canvasRef.current, { members, ...text.current, ...assets.current });
  };

  const paint = () => {
    const kit = assets.current;
    if (kit.countries) {
      kit.mapLayer = paintPosterMap(kit.countries, members, PIXELS, kit.theme, kit.theme === 'classic' && kit.states);
    }
    draw();
  };

  // The map layer depends on the look. Classic also needs the state outlines and the cut-outs.
  useEffect(() => {
    let current = true;
    const kit = assets.current;
    kit.theme = lastLook = look;
    paint();
    if (look === 'classic' && !kit.states) {
      loadStates()
        .then(states => {
          kit.states = states;
          if (current) paint();
        })
        .catch(() => {});
    }
    if (look === 'classic' && !kit.cutouts) {
      loadCutouts(members).then(cutouts => {
        kit.cutouts = cutouts;
        if (current) draw();
      });
    }
    return () => {
      current = false;
    };
  }, [look]);

  useEffect(() => {
    text.current = { title, subtitle };
    draw();
  }, [title, subtitle]);

  useEffect(() => {
    let open = true;

    (async () => {
      const [countries, logo] = await Promise.all([
        loadCountries().catch(() => null),
        loadImage(`${BASE}anking-logo.svg`).catch(() => null),
        document.fonts.load('700 20px Rajdhani'),
        document.fonts.load('600 11px Rajdhani'),
        document.fonts.load('500 10px Poppins'),
      ]);
      if (!open) return;
      assets.current.logo = logo;
      assets.current.countries = countries;
      paint();

      // A few photos at a time keeps memory low on phones
      const queue = [...withPhoto];
      const worker = async () => {
        for (let member = queue.shift(); member && open; member = queue.shift()) {
          try {
            assets.current.photos.set(member.id, await loadPhoto(getImageUrl(member.image)));
          } catch {
            // The card keeps the member's initials
          }
          if (!open) return;
          setLoaded(count => count + 1);
          draw();
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    })();

    return () => {
      open = false;
    };
  }, [members]);

  // The page behind is out of reach while the dialog is open, and focus returns to it after
  useEffect(() => {
    const behind = [...rootRef.current.parentElement.children].filter(el => el !== rootRef.current);
    behind.forEach(el => (el.inert = true));
    return () => {
      behind.forEach(el => (el.inert = false));
      opener?.focus?.();
    };
  }, []);

  useEffect(() => {
    const onKey = event => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const ready = loaded >= withPhoto.length;
  const missing = members.length - withPhoto.length;

  const download = () => {
    setError(null);
    try {
      canvasRef.current.toBlob(blob => {
        if (!blob) return setError('The image could not be saved.');
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `${title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'anking-team'}.png`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }, 'image/png');
    } catch {
      setError('The image could not be saved.');
    }
  };

  return (
    <div className="poster" ref={rootRef} role="dialog" aria-modal="true" aria-labelledby="poster-title">
      <div className="poster-bar">
        <h2 id="poster-title">Export image</h2>
        {onTeam && (
          <label className="poster-field">
            Team
            <select value={teamId} onChange={event => onTeam(event.target.value)}>
              <option value="all">Everyone</option>
              {teams.map(group => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="poster-field">
          Title
          <input value={title} onChange={editText('title', setTitle)} autoFocus />
        </label>
        <label className="poster-field wide">
          Subtitle
          <input value={subtitle} onChange={editText('subtitle', setSubtitle)} />
        </label>
        <div className="poster-looks" role="group" aria-label="Style">
          {Object.entries(LOOKS).map(([option, label]) => (
            <button key={option} className="pill-button" aria-pressed={look === option} onClick={() => setLook(option)}>
              {label}
            </button>
          ))}
        </div>
        <div className="poster-actions">
          <p className="poster-status" role="status">
            {error ||
              (ready
                ? `${members.length} members${missing ? ` · ${missing} without a photo` : ''} · 3840 × 2160 PNG`
                : `Loading photos ${loaded} of ${withPhoto.length}`)}
          </p>
          <button className="pill-button gold" onClick={download} disabled={!ready}>
            Download image
          </button>
          <button className="pill-button solid" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      <div className="poster-preview">
        <canvas ref={canvasRef} width={WIDTH * PIXELS} height={HEIGHT * PIXELS} aria-label={`${title}: map of ${members.length} members`} />
      </div>
    </div>
  );
}

export default Poster;
