import { paintMap } from './map.js';
import { countryOf, initials, stateOf } from './stats.js';

// The poster is laid out at 1920 x 1080 and drawn at any pixel scale
export const WIDTH = 1920;
export const HEIGHT = 1080;
const BAND = 96;
const MARGIN = 16;
const LOGO = { width: 231, height: 58, clear: 22 }; // clear space is the crown's height

const BLUE = '#01B2EA';
const GOLD = '#F1A648';
const NAVY = '#111827';
const SLATE = '#5F6B7B';
const WHITE = '#FFFFFF';
const SKY_WASH = '#EAF7FD';
const GOLD_WASH = '#FFF4E3';

// Light and dark follow the app. Classic redraws the handmade 2024 poster in AnKing colours:
// wider cards with a cut-out bust that stands `rise` above them, set on a staggered grid,
// white dots and lines, and every state border. Gold frames the page (title band, school strips)
// and blue marks where members are. Text on the gold is navy: the brand never sets white on gold.
export const LOOKS = {
  dark: { page: NAVY, land: '#3A4B68', border: NAVY, line: 'rgba(255, 255, 255, 0.8)', ring: NAVY, dot: GOLD },
  light: { page: GOLD_WASH, land: '#EFD9B4', border: WHITE, line: 'rgba(17, 24, 39, 0.5)', ring: NAVY, dot: GOLD },
  classic: { page: NAVY, land: '#4E5F7D', border: NAVY, line: WHITE, casing: 'rgba(17, 24, 39, 0.45)', ring: NAVY, dot: WHITE, rise: 26, width: 250, gutter: 30, stagger: true },
};

// Miller projection, cropped to the inhabited latitudes
const miller = lat => 1.25 * Math.log(Math.tan(Math.PI / 4 + (0.4 * lat * Math.PI) / 180));
const TOP = miller(84);
const UNIT = WIDTH / (2 * Math.PI);

export function project(lng, lat) {
  return [((lng + 180) / 360) * WIDTH, BAND + (TOP - miller(lat)) * UNIT];
}

// Title and line beside it, from a team name like "AnKing Illustrators - 2026"
export function posterText(teamName) {
  if (!teamName) return { title: 'The AnKing team', subtitle: 'We are grateful for your help!' };
  const year = teamName.match(/\b20\d\d\b/)?.[0];
  const title = teamName.split(/\s[•|-]\s/)[0].replace(/\b20\d\d\b/, '').trim();
  return {
    title: title || teamName,
    subtitle: year ? `We are grateful for your help during the year ${year}!` : 'We are grateful for your help!',
  };
}

// Cards shrink as the team grows, so every member fits around the map
const SCALES = [1.4, 1.2, 1, 0.85, 0.72];

// The card size a team of this many starts from
export function cardSize(count, width = 236) {
  const scale = count <= 12 ? 1.4 : count <= 24 ? 1.2 : count <= 30 ? 1 : 0.85;
  return { scale, width: width * scale, height: 60 * scale };
}

const inside = (rect, [x, y], pad) =>
  x > rect.x - pad && x < rect.x + rect.width + pad && y > rect.y - pad && y < rect.y + rect.height + pad;

// Where a leader line meets its card: the point of the card nearest the place
export const attach = ([x, y], slot) => [
  Math.max(slot.x, Math.min(slot.x + slot.width, x)),
  Math.max(slot.y, Math.min(slot.y + slot.height, y)),
];

// Length of the line from (ax, ay) to (bx, by) that lies inside the rectangle
function lengthInside(ax, ay, bx, by, left, top, right, bottom) {
  const dx = bx - ax;
  const dy = by - ay;
  let from = 0;
  let to = 1;
  if (dx === 0 ? ax < left || ax > right : false) return 0;
  if (dy === 0 ? ay < top || ay > bottom : false) return 0;
  if (dx !== 0) {
    const a = (left - ax) / dx;
    const b = (right - ax) / dx;
    from = Math.max(from, Math.min(a, b));
    to = Math.min(to, Math.max(a, b));
  }
  if (dy !== 0) {
    const a = (top - ay) / dy;
    const b = (bottom - ay) / dy;
    from = Math.max(from, Math.min(a, b));
    to = Math.min(to, Math.max(a, b));
  }
  return to > from ? (to - from) * Math.hypot(dx, dy) : 0;
}

// Total length of leader lines that run under a card other than their own
export function hiddenLines(anchors, slots, lift = 0) {
  let hidden = 0;
  anchors.forEach((anchor, a) => {
    if (!slots[a]) return;
    const [ex, ey] = attach(anchor, slots[a]);
    slots.forEach((slot, b) => {
      if (!slot || a === b) return;
      hidden += lengthInside(anchor[0], anchor[1], ex, ey, slot.x, slot.y - lift, slot.x + slot.width, slot.y + slot.height);
    });
  });
  return hidden;
}

// Places one card per anchor. Cards start at the size for the team and step down a size while
// a member is left without a card or a leader line still runs under someone else's card.
// rise leaves room above each card for a photo that stands taller than it.
export function layoutCards(anchors, { rise = 0, width = 236, gutter = 18, stagger = false } = {}) {
  let best = null;
  for (const scale of SCALES.slice(SCALES.indexOf(cardSize(anchors.length).scale))) {
    const slots = settle(anchors, scale, rise, width, gutter, stagger);
    const missing = slots.filter(slot => !slot).length;
    const hidden = hiddenLines(anchors, slots, rise * scale);
    if (!best || missing < best.missing || (missing === best.missing && hidden < best.hidden)) {
      best = { slots, missing, hidden };
    }
    if (!missing && hidden < 40) break;
  }
  return best ? best.slots : [];
}

// One layout at one card size, on a grid. Slots near an anchor or over the logo stay empty,
// so a crowded country stays in view. Cards then trade slots, or move to free ones, until
// the leader lines are short and none runs under another member's card.
function settle(anchors, scale, rise, base, gutter, stagger) {
  const width = base * scale;
  const height = 60 * scale;
  const lift = rise * scale;
  const pitchX = width + gutter * scale;
  const pitchY = height + 20 * scale + lift;
  const top = BAND + MARGIN + 6 * scale + lift;
  const columns = Math.floor((WIDTH - 2 * MARGIN + gutter * scale) / pitchX);
  const left = (WIDTH - columns * pitchX + gutter * scale) / 2;
  const logo = { x: 0, y: HEIGHT - LOGO.height - 24 - LOGO.clear, width: 28 + LOGO.width + LOGO.clear, height: HEIGHT };

  const grid = [];
  for (let column = 0; column < columns; column++) {
    for (let y = top + (stagger && column % 2 ? pitchY / 2 : 0); y + height <= HEIGHT - MARGIN; y += pitchY) {
      grid.push({ x: left + column * pitchX, y, width, height });
    }
  }

  let slots = grid;
  for (const pad of [44, 26, 10]) {
    const clear = grid.filter(
      slot =>
        !anchors.some(anchor => inside({ ...slot, y: slot.y - lift, height: height + lift }, anchor, pad * scale)) &&
        !(slot.x < logo.x + logo.width && slot.y + slot.height > logo.y)
    );
    if (clear.length >= anchors.length * (pad > 10 ? 1.25 : 1)) {
      slots = clear;
      break;
    }
  }

  const reach = (anchor, slot) => Math.hypot(anchor[0] - (slot.x + width / 2), anchor[1] - (slot.y + height / 2));

  // Start with each card in the nearest free slot
  const chosen = new Array(anchors.length).fill(-1);
  const owner = new Array(slots.length).fill(-1);
  for (let round = 0; round < Math.min(anchors.length, slots.length); round++) {
    let best = null;
    anchors.forEach((anchor, a) => {
      if (chosen[a] !== -1) return;
      slots.forEach((slot, s) => {
        if (owner[s] !== -1) return;
        const d = reach(anchor, slot);
        if (!best || d < best.d) best = { a, s, d };
      });
    });
    chosen[best.a] = best.s;
    owner[best.s] = best.a;
  }

  const placed = () => chosen.map(s => (s === -1 ? null : slots[s]));

  // How far card a's line runs under card b
  const under = (a, b) => {
    if (a === b || chosen[a] === -1 || chosen[b] === -1) return 0;
    const slot = slots[chosen[b]];
    const [ex, ey] = attach(anchors[a], slots[chosen[a]]);
    return lengthInside(anchors[a][0], anchors[a][1], ex, ey, slot.x, slot.y - lift, slot.x + slot.width, slot.y + slot.height);
  };

  // The part of the layout's cost that card a, and card b if it trades with a, have a share in.
  // A move changes nothing else, so comparing this before and after is enough.
  const share = (a, b) => {
    let hidden = 0;
    for (let i = 0; i < anchors.length; i++) {
      hidden += under(a, i) + under(i, a);
      if (b !== -1 && i !== a) hidden += under(b, i) + under(i, b);
    }
    return 10 * hidden + reach(anchors[a], slots[chosen[a]]) + (b === -1 ? 0 : reach(anchors[b], slots[chosen[b]]));
  };

  // Gives card a the slot s. Whoever held s takes the slot a leaves.
  const move = (a, s) => {
    const from = chosen[a];
    const other = owner[s];
    chosen[a] = s;
    owner[s] = a;
    owner[from] = other;
    if (other !== -1) chosen[other] = from;
    return from;
  };

  // Annealing: early on a worse layout is sometimes kept, which gets cards out of dead ends.
  // The seed is fixed, so the same team always gets the same poster.
  let seed = 7;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const steps = 600 * anchors.length;
  let now = 0; // cost since the start: only differences matter
  let best = 0;
  let kept = chosen.slice();
  for (let step = 0; step < steps; step++) {
    const a = Math.floor(random() * anchors.length);
    const s = Math.floor(random() * slots.length);
    if (chosen[a] === -1 || chosen[a] === s) continue;
    const other = owner[s];
    const before = share(a, other);
    const from = move(a, s);
    const next = now + share(a, other) - before;
    if (next < now || random() < Math.exp((now - next) / (40 * (1 - step / steps)))) {
      now = next;
      if (now < best) {
        best = now;
        kept = chosen.slice();
      }
    } else {
      move(a, from);
    }
  }
  owner.fill(-1);
  kept.forEach((s, a) => {
    chosen[a] = s;
    if (s !== -1) owner[s] = a;
  });

  // Then only moves that help
  for (let pass = 0, improved = true; improved && pass < 6; pass++) {
    improved = false;
    for (let a = 0; a < anchors.length; a++) {
      for (let s = 0; s < slots.length; s++) {
        if (chosen[a] === -1 || chosen[a] === s) continue;
        const other = owner[s];
        const before = share(a, other);
        const from = move(a, s);
        if (share(a, other) < before - 0.01) {
          improved = true;
        } else {
          move(a, from);
        }
      }
    }
  }

  return placed();
}

// The map layer is painted once and reused for every redraw
export function paintPosterMap(countries, members, pixels, theme, states) {
  const look = LOOKS[theme] || LOOKS.dark;
  const highlighted = new Set(members.map(countryOf));

  // With state outlines, the United States is drawn and marked state by state
  const memberStates = new Set(members.map(stateOf).filter(Boolean));
  const known = new Set((states || []).map(state => state.name));
  if (states && [...memberStates].every(name => known.has(name))) highlighted.delete('United States');

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * pixels;
  canvas.height = HEIGHT * pixels;
  const ctx = canvas.getContext('2d');
  ctx.scale(pixels, pixels);
  ctx.fillStyle = look.page;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  paintMap(ctx, countries, {
    project,
    land: look.land,
    highlight: BLUE,
    highlighted,
    border: look.border,
    lineWidth: 0.7,
  });
  paintMap(ctx, states || [], {
    project,
    land: highlighted.has('United States') ? BLUE : look.land,
    highlight: BLUE,
    highlighted: memberStates,
    border: look.border,
    lineWidth: 0.7,
  });
  return canvas;
}

// Shortens text with an ellipsis until it fits
function fit(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text.length;
  while (cut > 1 && ctx.measureText(`${text.slice(0, cut).trimEnd()}…`).width > maxWidth) cut--;
  return `${text.slice(0, cut).trimEnd()}…`;
}

// Sets a Rajdhani Bold size that fits, stepping down to the floor before any cut
function shrinkToFit(ctx, text, maxWidth, size, floor, scale) {
  for (;;) {
    ctx.font = `700 ${size * scale}px Rajdhani, sans-serif`;
    if (size <= floor || ctx.measureText(text).width <= maxWidth) return fit(ctx, text, maxWidth);
    size -= 0.5;
  }
}

function drawHeader(ctx, title, subtitle) {
  ctx.fillStyle = GOLD;
  ctx.fillRect(0, 0, WIDTH, BAND);
  ctx.fillStyle = NAVY;
  ctx.textBaseline = 'middle';

  const lines = [];
  if (subtitle) {
    ctx.font = '700 32px Rajdhani, sans-serif';
    let line = '';
    for (const word of subtitle.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > 500) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    lines.push(line);
    if (lines.length > 2) lines.splice(1, Infinity, fit(ctx, lines.slice(1).join(' '), 500));
  }
  const subtitleWidth = Math.max(0, ...lines.map(line => ctx.measureText(line).width));
  const room = WIDTH - 2 * 28 - (lines.length ? subtitleWidth + 56 : 0);

  const heading = title.toUpperCase();
  let size = 88;
  do {
    ctx.font = `700 ${size}px Rajdhani, sans-serif`;
  } while (ctx.measureText(heading).width > room && --size > 28);
  ctx.fillText(fit(ctx, heading, room), 28, BAND / 2 + 4);
  const end = 28 + Math.min(ctx.measureText(heading).width, room);

  if (!lines.length) return;
  ctx.fillRect(end + 26, 20, 5, BAND - 40);
  ctx.font = '700 32px Rajdhani, sans-serif';
  lines.forEach((line, i) => {
    ctx.fillText(line, end + 56, BAND / 2 + 2 + (i - (lines.length - 1) / 2) * 34);
  });
}

// School for the strip, or the place when the card has none. A name too long for the strip
// loses its generic ending ("School of Medicine") before anything is cut.
function fitSchool(ctx, member, maxWidth, size, floor, scale) {
  const school = (member.university || (member.location || '').replace(/, United States$/, '')).toUpperCase();
  const full = shrinkToFit(ctx, school, maxWidth, size, floor, scale);
  if (!full.endsWith('…')) return full;
  const short = school.replace(/\s+(SCHOOL|COLLEGE|FACULTY) OF (OSTEOPATHIC )?MEDICINE\b.*$/, '');
  return shrinkToFit(ctx, short, maxWidth, size, floor, scale);
}

function drawCard(ctx, member, slot, scale, photo) {
  const { x, y, width, height } = slot;
  const radius = 34 * scale;
  const cx = x + 32 * scale;
  const cy = y + height / 2;
  const textX = x + 76 * scale;
  const textWidth = width - 86 * scale;

  ctx.save();
  ctx.shadowColor = 'rgba(17, 24, 39, 0.15)';
  ctx.shadowBlur = 12 * scale;
  ctx.shadowOffsetY = 3 * scale;
  ctx.fillStyle = WHITE;
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, 10 * scale);
  ctx.fill();
  ctx.restore();

  // School strip along the bottom, clipped to the card's corners
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, 10 * scale);
  ctx.clip();
  ctx.fillStyle = GOLD;
  ctx.fillRect(x + 40 * scale, y + height - 18 * scale, width, 18 * scale);
  ctx.restore();

  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = NAVY;
  ctx.fillText(shrinkToFit(ctx, member.name || '', textWidth, 19, 14, scale), textX, y + 21 * scale);
  ctx.fillText(fitSchool(ctx, member, textWidth + 4 * scale, 10, 7.5, scale), textX, y + height - 5.5 * scale);
  ctx.fillStyle = SLATE;
  ctx.font = `500 ${10 * scale}px Poppins, sans-serif`;
  ctx.fillText(fit(ctx, member.title || '', textWidth), textX, y + 35 * scale);

  // Photo, or initials when there is none
  ctx.fillStyle = WHITE;
  ctx.beginPath();
  ctx.arc(cx, cy, radius + 3 * scale, 0, Math.PI * 2);
  ctx.fill();
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.clip();
  if (photo) {
    drawPhoto(ctx, photo, cx - radius, cy - radius, radius * 2, radius * 2);
  } else {
    ctx.fillStyle = SKY_WASH;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.fillStyle = NAVY;
    ctx.font = `700 ${26 * scale}px Rajdhani, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initials(member.name), cx, cy + scale);
  }
  ctx.restore();
}

// Portrait crop that keeps the head: centred across, near the top down
// White backs a see-through photo
function drawPhoto(ctx, photo, x, y, width, height) {
  const side = Math.min(photo.width, (photo.height * width) / height);
  const tall = (side * height) / width;
  ctx.fillStyle = WHITE;
  ctx.fillRect(x, y, width, height);
  ctx.drawImage(photo, (photo.width - side) / 2, (photo.height - tall) * 0.15, side, tall, x, y, width, height);
}

// The 2024 card: name, title and school strip set to the right, and a cut-out bust on the
// left that stands above the card. Without a cut-out the photo stands there in a frame.
function drawClassicCard(ctx, member, slot, scale, photo, cutout, rise) {
  const { x, y, width, height } = slot;
  const column = width * 0.4;
  const strip = 16 * scale;
  const right = x + width - 10 * scale;
  const textWidth = width * 0.6 - 12 * scale;
  const tall = height + rise * scale;
  const card = () => {
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, 5 * scale);
  };

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.4)';
  ctx.shadowBlur = 10 * scale;
  ctx.shadowOffsetY = 3 * scale;
  ctx.fillStyle = WHITE;
  card();
  ctx.fill();
  ctx.restore();

  ctx.save();
  card();
  ctx.clip();
  ctx.fillStyle = GOLD;
  ctx.fillRect(x + column * 0.9, y + height - strip, width, strip);
  ctx.restore();

  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = NAVY;
  ctx.fillText(shrinkToFit(ctx, member.name || '', textWidth, 21, 14, scale), right, y + 22 * scale);
  ctx.fillText(fitSchool(ctx, member, textWidth, 9, 7.5, scale), right, y + height - 4.8 * scale);
  ctx.fillStyle = SLATE;
  ctx.font = `600 ${11 * scale}px Rajdhani, sans-serif`;
  ctx.fillText(fit(ctx, member.title || '', textWidth), right, y + 36 * scale);
  ctx.textAlign = 'left';

  if (cutout) {
    const wide = (tall * cutout.width) / cutout.height;
    ctx.drawImage(cutout, x + scale, y + height - tall, wide, tall);
    return;
  }

  const frame = photo
    ? [x + 6 * scale, y + height - tall, column - 14 * scale, tall - 6 * scale]
    : [x + 6 * scale, y + 6 * scale, column - 14 * scale, height - 12 * scale];
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(...frame, 4 * scale);
  ctx.clip();
  if (photo) {
    drawPhoto(ctx, photo, ...frame);
  } else {
    ctx.fillStyle = SKY_WASH;
    ctx.fillRect(...frame);
    ctx.fillStyle = NAVY;
    ctx.font = `700 ${24 * scale}px Rajdhani, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initials(member.name), frame[0] + frame[2] / 2, frame[1] + frame[3] / 2);
    ctx.textAlign = 'left';
  }
  ctx.restore();
}

// Members in one city each get their own dot, set around the shared place
export function fanOut(anchors) {
  return anchors.map(([x, y], i) => {
    const shared = anchors.slice(0, i).filter(([px, py]) => Math.hypot(px - x, py - y) < 6).length;
    if (!shared) return [x, y];
    const reach = 6 + shared * 2;
    return [x + Math.cos(shared * 2.4) * reach, y + Math.sin(shared * 2.4) * reach];
  });
}

// The layout takes a moment to settle, so it is kept until the places or the look change
let settled = { key: '', slots: [] };

// Draws the whole poster. photos and cutouts map member id -> image; logo is the colour lockup.
export function drawPoster(canvas, { members, title, subtitle, mapLayer, photos, cutouts, logo, theme }) {
  const look = LOOKS[theme] || LOOKS.dark;
  const ctx = canvas.getContext('2d');
  const pixels = canvas.width / WIDTH;
  ctx.setTransform(pixels, 0, 0, pixels, 0, 0);
  ctx.textAlign = 'left';

  if (mapLayer) {
    ctx.drawImage(mapLayer, 0, 0, WIDTH, HEIGHT);
  } else {
    ctx.fillStyle = look.page;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
  }
  drawHeader(ctx, title, subtitle);

  const placed = members.filter(member => Number.isFinite(member.lat) && Number.isFinite(member.lng));
  const anchors = fanOut(placed.map(member => project(member.lng, member.lat)));
  const key = JSON.stringify([anchors, look.rise, look.width]);
  if (settled.key !== key) settled = { key, slots: layoutCards(anchors, look) };
  const { slots } = settled;
  const scale = (slots.find(Boolean)?.width || look.width || 236) / (look.width || 236);

  // Leader lines run from each place to the nearest edge of its card
  // A darker casing under the line keeps it readable where it crosses blue land
  for (const [stroke, lineWidth] of [[look.casing, 3], [look.line, 1.5]]) {
    if (!stroke) continue;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    anchors.forEach((anchor, i) => {
      if (!slots[i]) return;
      ctx.beginPath();
      ctx.moveTo(...anchor);
      ctx.lineTo(...attach(anchor, slots[i]));
      ctx.stroke();
    });
  }

  ctx.fillStyle = look.dot;
  ctx.strokeStyle = look.ring;
  ctx.lineWidth = 1.5;
  for (const [ax, ay] of anchors) {
    ctx.beginPath();
    ctx.arc(ax, ay, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  placed.forEach((member, i) => {
    if (!slots[i]) return;
    if (look.rise) drawClassicCard(ctx, member, slots[i], scale, photos?.get(member.id), cutouts?.get(member.id), look.rise);
    else drawCard(ctx, member, slots[i], scale, photos?.get(member.id));
  });

  if (logo) {
    const width = (logo.naturalWidth / logo.naturalHeight) * LOGO.height;
    ctx.drawImage(logo, 28, HEIGHT - LOGO.height - 24, width, LOGO.height);
  }
}
