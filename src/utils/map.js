// Outlines as flat [lng, lat, ...] rings: Natural Earth 1:110m countries and
// US Census 1:10m states (both public domain)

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

// Lines every 15 degrees, as in an atlas
function paintGrid(ctx, project, colour, lineWidth) {
  const lines = new Path2D();
  for (let lng = -180; lng < 180; lng += 15) {
    lines.moveTo(...project(lng, 75));
    lines.lineTo(...project(lng, -75));
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    lines.moveTo(...project(-180, lat));
    lines.lineTo(...project(180, lat));
  }
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = colour;
  ctx.stroke(lines);
}

// Paints every country through project(lng, lat) -> [x, y]. Highlighted names get their own fill,
// and the chosen one another. With `coast` set, the sea grows paler in steps toward the land;
// with `grid` set, it carries latitude and longitude lines.
export function paintMap(
  ctx,
  list,
  { project, land, highlight, highlighted, chosen, chosenFill, border, lineWidth, coast, grid }
) {
  if (grid) paintGrid(ctx, project, grid, lineWidth * 0.8);
  ctx.lineJoin = 'round';

  const shapes = [];
  const coasts = new Path2D();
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

    shapes.push([country.name, fill, outline]);
    if (coast) coasts.addPath(outline);
  }

  if (coast) {
    ctx.strokeStyle = coast;
    for (const reach of [22, 13, 6]) {
      ctx.lineWidth = lineWidth * reach;
      ctx.stroke(coasts);
    }
  }

  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = border;
  for (const [name, fill, outline] of shapes) {
    ctx.fillStyle = chosen && name === chosen ? chosenFill : highlighted.has(name) ? highlight : land;
    ctx.fill(fill, 'evenodd');
    ctx.stroke(outline);
  }
}
