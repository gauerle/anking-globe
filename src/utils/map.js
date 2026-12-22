// Outlines as flat [lng, lat, ...] rings: Natural Earth 1:110m countries and
// US Census 1:10m states (both public domain)

import { countryName } from './countries.js';

const files = {};

function loadOutlines(file) {
  files[file] ??= fetch(`${import.meta.env.BASE_URL}${file}`)
    .then(res => {
      if (!res.ok) throw new Error(`Map failed to load: ${res.status}`);
      return res.json();
    })
    .catch(error => {
      delete files[file];
      throw error;
    });
  return files[file];
}

export const loadCountries = () => loadOutlines('countries.json');
export const loadStates = () => loadOutlines('us-states.json');

// Edges the data adds where it cuts a country at the date line or the south pole
const isCut = (lng, lat) => Math.abs(lng) > 179.9 || lat < -89.9;

// Paints every country through project(lng, lat) -> [x, y]; highlighted names get their own fill
export function paintMap(ctx, list, { project, land, highlight, highlighted, border, lineWidth }) {
  ctx.lineJoin = 'round';
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = border;

  for (const country of list) {
    const fill = new Path2D();
    const outline = new Path2D();

    for (const ring of country.rings) {
      for (let i = 0; i <= ring.length; i += 2) {
        const at = i % ring.length;
        const [x, y] = project(ring[at], ring[at + 1]);
        if (i === 0) {
          fill.moveTo(x, y);
          outline.moveTo(x, y);
          continue;
        }
        fill.lineTo(x, y);
        const cut = isCut(ring[at], ring[at + 1]) && isCut(ring[i - 2], ring[i - 1]);
        if (cut) outline.moveTo(x, y);
        else outline.lineTo(x, y);
      }
      fill.closePath();
    }

    ctx.fillStyle = highlighted.has(country.name) || highlighted.has(countryName(country.name)) ? highlight : land;
    ctx.fill(fill, 'evenodd');
    ctx.stroke(outline);
  }
}
