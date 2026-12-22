import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Avatar } from './MemberCard';
import { loadCountries, paintMap } from '../utils/map';
import { countryOf } from '../utils/stats';
import { getImageUrl } from '../utils/api';
import { nudgeApart } from '../utils/nudge';
import { groupNearby } from '../utils/group';

const RADIUS = 100;
const FIT_DISTANCE = 328; // globe fills about 88% of the stage height
const MIN_GAP = 1.5; // degrees between markers that share a city
const START = { lat: 28, lng: -35 };
const MEMBER_ZOOM = 0.66; // share of the fit distance when a member is selected
const GROUP_ZOOM = 0.5; // the same, when a group of photos is opened
const GROUP_UNTIL = 2.5; // from this zoom on there is room for every photo, so nothing is grouped
const GROUP_REACH = 1.5; // how far a group gathers photos, in photo widths
const PIXEL_RATIO = Math.min(window.devicePixelRatio || 1, 2);
// The painted map is the biggest thing held in memory. A small screen never shows more
// than a 2048-pixel-wide map can give, so only larger screens get the sharper 4096 one.
const MAP_WIDTH = Math.PI * 0.88 * Math.min(window.screen.width, window.screen.height) * PIXEL_RATIO > 2600 ? 4096 : 2048;
// While the globe only turns by itself it moves a fraction of a pixel a frame, so 30 frames a second
// look the same as 60 (or 120 on fast screens) at a fraction of the work
const IDLE_FRAME_MS = 1000 / 30;
// After a drag the globe keeps gliding for a moment, and that glide is drawn at full rate
const SETTLE_MS = 1500;

// Light mode is the day side and dark mode the night side. Countries with members are AnKing blue,
// and the one chosen in the panel is gold.
const PALETTES = {
  light: {
    ocean: '#C9EAFA', shade: '#72C2EA', haze: '#FFFFFF', air: '#7CCBF0', glow: 0.6, dim: 0.9,
    land: '#FBFDFE', member: '#01B2EA', chosen: '#F1A648', border: '#B9DDEE',
    coast: 'rgba(255, 255, 255, 0.24)', grid: 'rgba(1, 110, 160, 0.13)',
  },
  dark: {
    ocean: '#1B3563', shade: '#0A152C', haze: '#2F9BD0', air: '#2E9FD8', glow: 0.55, dim: 0.75,
    land: '#3B5078', member: '#0AA6DA', chosen: '#F1A648', border: '#12213F',
    coast: 'rgba(90, 170, 220, 0.1)', grid: 'rgba(150, 200, 240, 0.09)',
  },
};

// The sun stands over the viewer's left shoulder and stays there while the globe turns
const SUN = 'const vec3 sun = vec3(-0.46, 0.56, 0.69);';
const AIR = 1.14; // how far the glow around the globe reaches, in globe radii

const SPHERE_VERTEX = `
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vNormal = normalize(normalMatrix * normal);
    vec4 place = modelViewMatrix * vec4(position, 1.0);
    vView = place.xyz;
    gl_Position = projectionMatrix * place;
  }
`;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function toVector(lat, lng, radius = 1) {
  const phi = ((90 - lat) * Math.PI) / 180;
  const theta = ((lng + 180) * Math.PI) / 180;
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

// Nudges a member off any marker already sitting on the same spot
function spread(member, placed) {
  const gap = (MIN_GAP * Math.PI) / 180;
  let v;
  for (let i = 0; i < 9; i++) {
    const angle = (i * Math.PI) / 4;
    const step = i === 0 ? 0 : MIN_GAP * (1 + i * 0.15);
    v = toVector(member.lat + Math.sin(angle) * step, member.lng + Math.cos(angle) * step);
    if (placed.every(p => p.angleTo(v) > gap)) break;
  }
  return v;
}

function Globe({ members, selectedId, onSelect, autoRotate, focus, country, theme = 'light', embed = false, children }) {
  const hostRef = useRef(null);
  const cardRef = useRef(null);
  const markersRef = useRef(null);
  const markerEls = useRef(new Map());
  const live = useRef({ points: [], selectedId: null, autoRotate: false });
  const flyTo = useRef(null);
  const paintLand = useRef(null);
  const hadSelection = useRef(false);
  const paintOcean = useRef(null);
  const invalidate = useRef(() => {});
  const painted = useRef('');
  const [intro, setIntro] = useState(true);
  const [groups, setGroups] = useState(() => new Map()); // leading member's id -> number of members
  const [zoomed, setZoomed] = useState(false);

  // The first-load pop-in of the photos runs once
  useEffect(() => {
    const timer = setTimeout(() => setIntro(false), 3200);
    return () => clearTimeout(timer);
  }, []);

  // Any change from React (a selection, the card's contents, new members) needs a fresh frame,
  // and the card is measured again in case its contents changed
  useEffect(() => {
    live.current.selectedId = selectedId;
    live.current.autoRotate = autoRotate;
    live.current.cardSize = null;
    invalidate.current();
  });

  useEffect(() => {
    const host = hostRef.current;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Each sphere is drawn whole with its back turned away, so no depth or stencil buffer is needed.
    // On sharp screens the extra pixels already smooth the rim, and multisampling would hold four
    // copies of a canvas that is millions of pixels; only standard screens keep it.
    const renderer = new THREE.WebGLRenderer({
      antialias: PIXEL_RATIO < 2,
      alpha: true,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });
    renderer.setPixelRatio(PIXEL_RATIO);
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 1, 2000);
    camera.position.copy(toVector(START.lat, START.lng, FIT_DISTANCE));

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = false;
    controls.enableZoom = !embed; // an embedded globe leaves the wheel to the host page
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.rotateSpeed = 0.5;
    controls.autoRotateSpeed = 0.4;

    // The glow of the air: brightest at the globe's rim, gone at its own edge, fuller on the sunny side
    const colours = {
      ocean: { value: new THREE.Color() },
      shade: { value: new THREE.Color() },
      haze: { value: new THREE.Color() },
      air: { value: new THREE.Color() },
      glow: { value: 0 },
      dim: { value: 1 },
    };
    const air = new THREE.Mesh(
      new THREE.SphereGeometry(RADIUS * AIR, 64, 32),
      new THREE.ShaderMaterial({
        uniforms: colours,
        side: THREE.BackSide,
        transparent: true,
        vertexShader: `
          varying vec3 vView;
          varying vec3 vCenter;
          void main() {
            vCenter = (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
            vec4 place = modelViewMatrix * vec4(position, 1.0);
            vView = place.xyz;
            gl_Position = projectionMatrix * place;
          }
        `,
        fragmentShader: `
          uniform vec3 air;
          uniform float glow;
          varying vec3 vView;
          varying vec3 vCenter;
          ${SUN}
          void main() {
            // How near this line of sight passes to the middle of the globe
            vec3 ray = normalize(vView);
            vec3 nearest = ray * dot(vCenter, ray) - vCenter;
            float height = (length(nearest) / ${RADIUS.toFixed(1)} - 1.0) / ${(AIR - 1).toFixed(2)};
            float lit = 0.72 + 0.28 * dot(normalize(nearest), sun);
            gl_FragColor = vec4(air, glow * lit * pow(clamp(1.0 - height, 0.0, 1.0), 2.4));
            #include <colorspace_fragment>
          }
        `,
      })
    );
    air.renderOrder = -1;
    scene.add(air);

    // Ocean: lit from the sun's side, with a thin haze where the globe curves away
    const ocean = new THREE.Mesh(
      new THREE.SphereGeometry(RADIUS, 96, 48),
      new THREE.ShaderMaterial({
        uniforms: colours,
        transparent: true, // solid, but see-through layers are drawn last, and the air belongs behind it
        vertexShader: SPHERE_VERTEX,
        fragmentShader: `
          uniform vec3 ocean;
          uniform vec3 shade;
          uniform vec3 haze;
          varying vec3 vNormal;
          varying vec3 vView;
          ${SUN}
          void main() {
            vec3 normal = normalize(vNormal);
            float light = smoothstep(-0.25, 0.95, dot(normal, sun));
            float edge = pow(1.0 - max(dot(normal, normalize(-vView)), 0.0), 3.5);
            gl_FragColor = vec4(mix(mix(shade, ocean, light), haze, edge * 0.7 * light), 1.0);
            #include <colorspace_fragment>
          }
        `,
      })
    );
    scene.add(ocean);

    // Land: countries painted on a flat map, wrapped around the globe
    const mapCanvas = document.createElement('canvas');
    mapCanvas.width = MAP_WIDTH;
    mapCanvas.height = MAP_WIDTH / 2;
    const mapTexture = new THREE.CanvasTexture(mapCanvas);
    mapTexture.colorSpace = THREE.SRGBColorSpace;
    mapTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const land = new THREE.Mesh(
      new THREE.SphereGeometry(RADIUS + 0.15, 96, 48),
      new THREE.ShaderMaterial({
        uniforms: { ...colours, map: { value: mapTexture } },
        transparent: true,
        vertexShader: SPHERE_VERTEX,
        fragmentShader: `
          uniform sampler2D map;
          uniform vec3 shade;
          uniform vec3 haze;
          uniform float dim;
          varying vec3 vNormal;
          varying vec3 vView;
          varying vec2 vUv;
          ${SUN}
          void main() {
            vec4 land = texture2D(map, vUv);
            vec3 normal = normalize(vNormal);
            float light = smoothstep(-0.25, 0.95, dot(normal, sun));
            float edge = pow(1.0 - max(dot(normal, normalize(-vView)), 0.0), 3.5);
            gl_FragColor = vec4(mix(land.rgb * mix(mix(vec3(dim), shade, 0.3), vec3(1.0), light), haze, edge * 0.6 * light), land.a);
            #include <colorspace_fragment>
          }
        `,
      })
    );
    land.renderOrder = 1;
    land.visible = false;
    scene.add(land);

    // Frames are drawn only when something has changed, so a still globe costs nothing
    let dirty = true;
    invalidate.current = () => {
      dirty = true;
    };

    paintOcean.current = palette => {
      for (const name of ['ocean', 'shade', 'haze', 'air']) colours[name].value.set(palette[name]);
      colours.glow.value = palette.glow;
      colours.dim.value = palette.dim;
      dirty = true;
    };

    // Once the map is on the graphics card, the canvas behind it is shrunk to free its memory.
    // Every repaint sizes it back up first.
    mapTexture.onUpdate = () => {
      mapCanvas.width = 1;
      mapCanvas.height = 1;
    };
    let lastPaint = null;
    paintLand.current = (countries, highlighted, palette, chosen) => {
      lastPaint = [countries, highlighted, palette, chosen];
      mapCanvas.width = MAP_WIDTH;
      mapCanvas.height = MAP_WIDTH / 2;
      const ctx = mapCanvas.getContext('2d');
      ctx.clearRect(0, 0, mapCanvas.width, mapCanvas.height);
      paintMap(ctx, countries, {
        project: (lng, lat) => [((lng + 180) / 360) * mapCanvas.width, ((90 - lat) / 180) * mapCanvas.height],
        land: palette.land,
        highlight: palette.member,
        highlighted,
        chosen,
        chosenFill: palette.chosen,
        coast: palette.coast,
        grid: palette.grid,
        border: palette.border,
        lineWidth: (2.5 * MAP_WIDTH) / 4096,
      });
      mapTexture.needsUpdate = true;
      land.visible = true;
      dirty = true;
    };

    // A lost graphics context comes back empty, and the map must be painted again from its data
    const onRestored = () => lastPaint && paintLand.current?.(...lastPaint);
    renderer.domElement.addEventListener('webglcontextrestored', onRestored);

    let width = 0;
    let height = 0;
    let fit = FIT_DISTANCE;
    const resize = () => {
      width = host.clientWidth;
      height = host.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();

      // Narrow stages pull the camera back so the globe still fits
      const nextFit = FIT_DISTANCE / Math.min(1, camera.aspect);
      camera.position.multiplyScalar(nextFit / fit);
      fit = nextFit;
      controls.minDistance = fit * 0.45;
      controls.maxDistance = fit;

      // Resizing clears the canvas, so draw at once to avoid a blank frame while the panel slides
      renderer.render(scene, camera);
      dirty = true;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    // Nothing is drawn while the globe is scrolled out of view (on phones the panel covers it)
    let onScreen = true;
    const visibility = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting;
      dirty = true;
    });
    visibility.observe(host);

    // A marker holding keyboard focus must not rotate out of view
    let markerFocused = false;
    const layer = markersRef.current;
    const onFocusChange = () => {
      markerFocused = Boolean(layer.querySelector('.marker:focus-visible'));
    };
    layer.addEventListener('focusin', onFocusChange);
    layer.addEventListener('focusout', onFocusChange);

    // Flights turn the globe in latitude and longitude, so it stays upright
    let flight = null;
    let dragging = false;
    const spherical = new THREE.Spherical();

    // Without a place, the flight only pulls back to the full globe
    flyTo.current = ({ lat, lng, zoom, group }) => {
      live.current.groupOpen = Boolean(group);
      const from = new THREE.Spherical().setFromVector3(camera.position);
      const target = lat == null ? camera.position.clone().setLength(fit) : toVector(lat, lng, fit * (group ? GROUP_ZOOM : zoom ? MEMBER_ZOOM : 1));
      const to = new THREE.Spherical().setFromVector3(target);
      const turn = ((((to.theta - from.theta + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
      flight = { from, to, turn, start: performance.now(), duration: reducedMotion ? 1 : 900 };
      dirty = true;
    };

    let settleUntil = 0;
    controls.addEventListener('start', () => {
      dragging = true;
      flight = null;
    });
    controls.addEventListener('end', () => {
      dragging = false;
      settleUntil = performance.now() + SETTLE_MS;
    });

    // The card's size is read once per change instead of every frame, so moving it never forces a layout
    const card = cardRef.current;
    const cardObserver = new ResizeObserver(() => {
      live.current.cardSize = null;
      dirty = true;
    });
    cardObserver.observe(card);

    const projected = new THREE.Vector3();

    const placeOverlay = () => {
      const state = live.current;
      const distance = camera.position.length();
      const horizon = RADIUS / distance;
      let selected = null;

      // Photos grow with the stage and with zoom, but slower than the zoom, so a crowd spreads out
      const zoom = (fit - RADIUS) / (distance - RADIUS);
      const pin = Math.round(clamp(Math.min(width, height) * 0.06, 34, 58) * clamp(zoom ** 0.6, 0.8, 2.4));
      if (pin !== state.pin) {
        markersRef.current.style.setProperty('--pin', `${pin}px`);
        state.pin = pin;
      }

      const away = distance < fit * 0.97;
      if (away !== state.zoomed) {
        state.zoomed = away;
        if (!away) state.groupOpen = false;
        setZoomed(away);
      }

      // Crowded photos sit a little apart so each face shows. Their places are fixed on the globe
      // and only change with the zoom, so they turn with it as one piece and close in on their
      // true spots as the view moves in.
      const perRadian = (RADIUS * height) / 2 / ((distance - RADIUS) * Math.tan((camera.fov * Math.PI) / 360));
      const room = pin / perRadian;

      // Where even that leaves a pile, one photo stands for its neighbours. The reach moves in steps,
      // so groups hold still through small changes in zoom.
      const reach = zoom < GROUP_UNTIL ? 1.3 ** Math.round(Math.log(room * GROUP_REACH) / Math.log(1.3)) : 0;
      const groupKey = `${reach}|${state.selectedId}`;
      if (groupKey !== state.groupKey) {
        state.groupKey = groupKey;
        state.groups = groupNearby(state.points, reach, state.selectedId);
        for (const point of state.points) point.grouped = true;
        for (const { lead } of state.groups) lead.grouped = false;
        state.room = null;
        setGroups(new Map(state.groups.filter(g => g.members.length > 1).map(g => [g.lead.id, g.members.length])));
      }

      // The small change in size while the panel slides is not worth a reshuffle
      if (!(Math.abs(room - state.room) < room * 0.02)) {
        nudgeApart(state.groups.map(({ lead, center }) => ({ home: center, normal: lead.normal })), room, room * 4);
        for (const { lead: point } of state.groups) point.position.copy(point.normal).multiplyScalar(RADIUS + 1);
        state.room = room;
      }

      for (const point of state.points) {
        if (!point.el) continue;
        const facing = point.normal.dot(camera.position) / distance;
        const opacity = clamp((facing - horizon) / 0.12, 0, 1);
        const hidden = point.grouped || opacity === 0;

        // Hidden markers leave the layout, so their lazy photos wait until they face the viewer
        if (hidden !== point.hidden) {
          point.el.style.display = hidden ? 'none' : '';
          point.hidden = hidden;
        }
        if (hidden) continue;

        projected.copy(point.position).project(camera);
        point.x = (projected.x * 0.5 + 0.5) * width;
        point.y = (-projected.y * 0.5 + 0.5) * height;
        // Most photos face the viewer fully, so their fade and press settings are written only when they change
        const fade = Math.round(opacity * 100) / 100;
        if (fade !== point.opacity) {
          point.el.style.opacity = fade;
          point.opacity = fade;
        }
        // A photo fading out at the rim must not take a press meant for a clear one under it
        const pressable = opacity >= 0.5;
        if (pressable !== point.pressable) {
          point.el.style.pointerEvents = pressable ? '' : 'none';
          point.pressable = pressable;
        }
        point.el.style.transform = `translate3d(${point.x}px, ${point.y}px, 0)`;
        if (point.id === state.selectedId) selected = point;
      }

      if (!selected) {
        if (state.cardShown !== false) card.style.visibility = 'hidden';
        state.cardShown = false;
        return;
      }
      state.cardSize ??= [card.offsetWidth, card.offsetHeight];
      const [cardWidth, cardHeight] = state.cardSize;
      const x = clamp(selected.x - cardWidth / 2, 8, width - cardWidth - 8);
      const gap = pin + 10;
      const above = selected.y - cardHeight - gap;
      const y = above < 8 ? selected.y + pin * 0.65 + 10 : above;
      if (state.cardShown !== true) card.style.visibility = 'visible';
      state.cardShown = true;
      card.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    };

    let raf;
    let lastUpdate = performance.now();
    const frame = now => {
      raf = requestAnimationFrame(frame);
      if (!onScreen) return;

      const state = live.current;
      controls.autoRotate =
        state.autoRotate && !state.selectedId && !state.groupOpen && !flight && !dragging && !markerFocused;
      // A globe that only turns by itself is drawn at a gentler rate; anything else is drawn at once
      if (controls.autoRotate && !dirty && now > settleUntil && now - lastUpdate < IDLE_FRAME_MS - 2) return;
      // The turn is measured in time, so it runs at the same speed on every screen and frame rate.
      // A long gap (a hidden tab, the globe scrolled away) is not made up in one jump.
      const elapsed = Math.min(now - lastUpdate, 100) / 1000;
      lastUpdate = now;

      if (flight) {
        const t = Math.min(1, (now - flight.start) / flight.duration);
        const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        spherical.set(
          flight.from.radius + (flight.to.radius - flight.from.radius) * eased,
          flight.from.phi + (flight.to.phi - flight.from.phi) * eased,
          flight.from.theta + flight.turn * eased
        );
        camera.position.setFromSpherical(spherical);
        if (t === 1) flight = null;
      }

      // update() reports whether the camera moved: by a turn, a drag, its easing or a flight
      const moved = controls.update(elapsed);
      if (!moved && !dirty) return;
      dirty = false;
      renderer.render(scene, camera);
      placeOverlay();
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      cardObserver.disconnect();
      visibility.disconnect();
      layer.removeEventListener('focusin', onFocusChange);
      layer.removeEventListener('focusout', onFocusChange);
      renderer.domElement.removeEventListener('webglcontextrestored', onRestored);
      invalidate.current = () => {};
      controls.dispose();
      air.geometry.dispose();
      air.material.dispose();
      ocean.geometry.dispose();
      ocean.material.dispose();
      land.geometry.dispose();
      land.material.dispose();
      mapTexture.dispose();
      paintLand.current = null;
      paintOcean.current = null;
      renderer.dispose();
      renderer.domElement.remove();
      flyTo.current = null;
    };
  }, []);

  useEffect(() => {
    const placed = [];
    live.current.points = members.map(member => {
      const home = spread(member, placed);
      placed.push(home);
      return {
        id: member.id,
        country: countryOf(member),
        photo: Boolean(getImageUrl(member.image)),
        home,
        normal: home.clone(),
        position: home.clone().multiplyScalar(RADIUS + 1),
        el: markerEls.current.get(member.id),
        hidden: null,
      };
    });
    live.current.room = null;
    live.current.groupKey = null;
    invalidate.current();
  }, [members]);

  // Painting the map is the costliest step, so it is skipped when the same countries are already shown
  useEffect(() => {
    const palette = PALETTES[theme] || PALETTES.light;
    const highlighted = new Set(members.map(countryOf));
    const key = `${theme}|${country}|${[...highlighted].sort().join('|')}`;
    let current = true;
    paintOcean.current?.(palette);
    if (key === painted.current) return undefined;
    loadCountries()
      .then(countries => {
        if (!current || !paintLand.current) return;
        paintLand.current(countries, highlighted, palette, country);
        painted.current = key;
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [members, theme, country]);

  // Closing the card pulls back to the full globe
  useEffect(() => {
    if (hadSelection.current && !selectedId) flyTo.current?.({});
    hadSelection.current = Boolean(selectedId);
  }, [selectedId]);

  useEffect(() => {
    if (focus) flyTo.current?.(focus);
  }, [focus]);

  // Markers sit above the canvas, so a wheel or drag that starts on one is passed down to it
  const toCanvas = event =>
    hostRef.current.querySelector('canvas')?.dispatchEvent(new event.constructor(event.type, event));

  // React listens to the wheel passively, so this listener is native: it zooms the globe
  // and keeps the page itself from scrolling or zooming. An embedded globe leaves the wheel to its host page.
  useEffect(() => {
    if (embed) return undefined;
    const layer = markersRef.current;
    const onWheel = event => {
      event.preventDefault();
      toCanvas(event);
    };
    layer.addEventListener('wheel', onWheel, { passive: false });
    return () => layer.removeEventListener('wheel', onWheel);
  }, [embed]);

  // Choosing a group moves in until its photos have room; choosing a photo selects that member
  const choose = id => {
    const group = live.current.groups?.find(({ lead, members }) => lead.id === id && members.length > 1);
    if (!group) return onSelect(id);
    const { x, y, z } = group.center;
    // The inverse of toVector
    const lat = 90 - (Math.acos(clamp(y, -1, 1)) * 180) / Math.PI;
    const lng = (Math.atan2(z, -x) * 180) / Math.PI - 180;
    flyTo.current?.({ lat, lng, group: true });
  };

  // A press that ends where it began selects the member; anything longer turns the globe
  const startPress = event => {
    const id = event.target.closest('.marker')?.dataset.id;
    if (!id || event.button !== 0) return;
    const { clientX, clientY } = event;
    toCanvas(event.nativeEvent);
    // The canvas keeps this pointer to its end, so the controls always see it lift
    hostRef.current.querySelector('canvas')?.setPointerCapture(event.pointerId);
    // A second finger is part of a pinch, never a choice
    if (!event.isPrimary) return;

    const done = new AbortController();
    window.addEventListener(
      'pointerup',
      up => {
        if (up.pointerId !== event.pointerId) return;
        done.abort();
        if (Math.hypot(up.clientX - clientX, up.clientY - clientY) < 6) choose(id);
      },
      { signal: done.signal }
    );
    // A second finger makes it a pinch. This press's own event still bubbles up to here, so it is skipped.
    window.addEventListener('pointerdown', down => down.pointerId !== event.pointerId && done.abort(), {
      signal: done.signal,
    });
    window.addEventListener('pointercancel', () => done.abort(), { signal: done.signal });
  };

  const groupLabel = member =>
    groups.has(member.id) &&
    `${member.name} and ${groups.get(member.id) - 1} more in ${countryOf(member) || 'this area'}. Zoom in to see them.`;

  return (
    <>
      <div className={`globe-canvas ${zoomed ? 'zoomed' : ''}`} ref={hostRef} />
      <div className={`markers ${intro ? 'intro' : ''} ${zoomed ? 'zoomed' : ''}`} ref={markersRef} onPointerDown={startPress}>
        {members.map((member, index) => (
          <button
            key={member.id}
            ref={el => {
              if (el) markerEls.current.set(member.id, el);
              else markerEls.current.delete(member.id);
            }}
            className={`marker ${country && countryOf(member) !== country ? 'away' : ''}`}
            data-id={member.id}
            style={{ display: 'none', '--i': index }}
            data-more={groups.has(member.id) ? `+${groups.get(member.id) - 1}` : undefined}
            aria-label={groupLabel(member) || member.name}
            aria-pressed={groups.has(member.id) ? undefined : member.id === selectedId}
            title={groupLabel(member) || member.name}
            onClick={event => event.detail === 0 && choose(member.id)} // keyboard; presses go through startPress
          >
            <Avatar member={member} size="pin" />
          </button>
        ))}
        <div className="member-card" ref={cardRef} style={{ visibility: 'hidden' }} aria-live="polite">
          {children}
        </div>
      </div>
      {zoomed && !selectedId && (
        <button className="round-button zoom-out" onClick={() => flyTo.current?.({})} aria-label="Show the whole globe" title="Show the whole globe">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
            <path d="M5 12h14" />
          </svg>
        </button>
      )}
    </>
  );
}

export default Globe;
