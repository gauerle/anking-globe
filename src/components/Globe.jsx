import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Avatar } from './MemberCard';
import { loadCountries, paintMap } from '../utils/map';
import { countryOf } from '../utils/stats';
import { nudgeApart } from '../utils/nudge';
import { matchesSearch } from '../utils/search';

const RADIUS = 100;
const FIT_DISTANCE = 328; // globe fills about 88% of the stage height
const MIN_GAP = 1.5; // degrees between markers that share a city
const START = { lat: 28, lng: -35 };
const MEMBER_ZOOM = 0.66; // share of the fit distance when a member is selected
const PIXEL_RATIO = Math.min(window.devicePixelRatio || 1, 2);
// The painted map is the biggest thing held in memory. A small screen never shows more
// than a 2048-pixel-wide map can give, so only larger screens get the sharper 4096 one.
const MAP_WIDTH = Math.PI * 0.88 * Math.min(window.screen.width, window.screen.height) * PIXEL_RATIO > 2600 ? 4096 : 2048;
// While the globe only turns by itself it moves a fraction of a pixel a frame, so 30 frames a second
// look the same as 60 (or 120 on fast screens) at a fraction of the work
const IDLE_FRAME_MS = 1000 / 30;
const KEY_TURN = Math.PI / 18; // 10 degrees for each arrow key press
const KEY_ZOOM = 0.88;
// After a drag the globe keeps gliding for a moment, and that glide is drawn at full rate
const SETTLE_MS = 1500;

// Countries with members are painted in AnKing blue
const PALETTES = {
  light: { ocean: '#F4FBFE', rim: '#CDEBF9', land: '#A8D8F0', member: '#01B2EA', border: '#FFFFFF' },
  dark: { ocean: '#17233A', rim: '#24334F', land: '#3A4B68', member: '#01B2EA', border: '#111827' },
};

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

function Globe({ members, selectedId, onSelect, autoRotate, focus, country, query = '', theme = 'light', embed = false, children }) {
  const hostRef = useRef(null);
  const cardRef = useRef(null);
  const markersRef = useRef(null);
  const markerEls = useRef(new Map());
  const live = useRef({ points: [], selectedId: null, autoRotate: false });
  const flyTo = useRef(null);
  const turnBy = useRef(null);
  const paintLand = useRef(null);
  const hadSelection = useRef(false);
  const focusCard = useRef(false);
  const paintOcean = useRef(null);
  const invalidate = useRef(() => {});
  const painted = useRef('');
  const [intro, setIntro] = useState(true);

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

    // Ocean: flat pale blue that deepens slightly toward the rim
    const ocean = new THREE.Mesh(
      new THREE.SphereGeometry(RADIUS, 96, 48),
      new THREE.ShaderMaterial({
        uniforms: {
          center: { value: new THREE.Color(PALETTES.light.ocean) },
          rim: { value: new THREE.Color(PALETTES.light.rim) },
        },
        vertexShader: `
          varying vec3 vNormal;
          void main() {
            vNormal = normalize(normalMatrix * normal);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform vec3 center;
          uniform vec3 rim;
          varying vec3 vNormal;
          void main() {
            float edge = pow(1.0 - max(vNormal.z, 0.0), 2.2);
            gl_FragColor = vec4(mix(center, rim, edge), 1.0);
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
      new THREE.MeshBasicMaterial({ map: mapTexture, transparent: true })
    );
    land.visible = false;
    scene.add(land);

    // Frames are drawn only when something has changed, so a still globe costs nothing
    let dirty = true;
    invalidate.current = () => {
      dirty = true;
    };

    paintOcean.current = palette => {
      ocean.material.uniforms.center.value.set(palette.ocean);
      ocean.material.uniforms.rim.value.set(palette.rim);
      dirty = true;
    };

    // Once the map is on the graphics card, the canvas behind it is shrunk to free its memory.
    // Every repaint sizes it back up first.
    mapTexture.onUpdate = () => {
      mapCanvas.width = 1;
      mapCanvas.height = 1;
    };
    let lastPaint = null;
    paintLand.current = (countries, highlighted, palette) => {
      lastPaint = [countries, highlighted, palette];
      mapCanvas.width = MAP_WIDTH;
      mapCanvas.height = MAP_WIDTH / 2;
      const ctx = mapCanvas.getContext('2d');
      ctx.clearRect(0, 0, mapCanvas.width, mapCanvas.height);
      paintMap(ctx, countries, {
        project: (lng, lat) => [((lng + 180) / 360) * mapCanvas.width, ((90 - lat) / 180) * mapCanvas.height],
        land: palette.land,
        highlight: palette.member,
        highlighted,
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

    // A marker holding keyboard focus must not rotate out of view, and a globe turned by keys holds still between them
    let markerFocused = false;
    const layer = markersRef.current;
    const onFocusChange = () => {
      markerFocused = Boolean(layer.querySelector('.marker:focus-visible')) || host.matches(':focus-visible');
    };
    host.addEventListener('focusin', onFocusChange);
    host.addEventListener('focusout', onFocusChange);
    layer.addEventListener('focusin', onFocusChange);
    layer.addEventListener('focusout', onFocusChange);

    // Flights turn the globe in latitude and longitude, so it stays upright
    let flight = null;
    let dragging = false;
    const spherical = new THREE.Spherical();

    // Without a place, the flight only pulls back to the full globe
    flyTo.current = ({ lat, lng, zoom }) => {
      const from = new THREE.Spherical().setFromVector3(camera.position);
      const target = lat == null ? camera.position.clone().setLength(fit) : toVector(lat, lng, zoom ? fit * MEMBER_ZOOM : fit);
      const to = new THREE.Spherical().setFromVector3(target);
      const turn = ((((to.theta - from.theta + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
      flight = { from, to, turn, start: performance.now(), duration: reducedMotion ? 1 : 900 };
      dirty = true;
    };

    // Turns by an angle east and north, and scales the distance; stays clear of the poles and the zoom limits
    turnBy.current = (east, north, scale = 1) => {
      flight = null;
      spherical.setFromVector3(camera.position);
      spherical.theta += east;
      spherical.phi = clamp(spherical.phi - north, 0.15, Math.PI - 0.15);
      spherical.radius = clamp(spherical.radius * scale, controls.minDistance, controls.maxDistance);
      camera.position.setFromSpherical(spherical);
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

      // Crowded photos sit a little apart so each face shows. Their places are fixed on the globe
      // and only change with the zoom, so they turn with it as one piece and close in on their
      // true spots as the view moves in.
      const perRadian = (RADIUS * height) / 2 / ((distance - RADIUS) * Math.tan((camera.fov * Math.PI) / 360));
      const room = pin / perRadian;
      // The small change in size while the panel slides is not worth a reshuffle
      if (!(Math.abs(room - state.room) < room * 0.02)) {
        nudgeApart(state.points, room, room * 4);
        for (const point of state.points) point.position.copy(point.normal).multiplyScalar(RADIUS + 1);
        state.room = room;
      }

      for (const point of state.points) {
        if (!point.el) continue;
        const facing = point.normal.dot(camera.position) / distance;
        const opacity = clamp((facing - horizon) / 0.12, 0, 1);
        const hidden = opacity === 0;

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
      // A hidden card cannot take focus, so a new one gets it here, on the first frame that shows it
      if (focusCard.current) {
        focusCard.current = false;
        card.querySelector('.member-card-body')?.focus({ preventScroll: true });
      }
    };

    let raf;
    let lastUpdate = performance.now();
    const frame = now => {
      raf = requestAnimationFrame(frame);
      if (!onScreen) return;

      const state = live.current;
      controls.autoRotate =
        state.autoRotate && !state.selectedId && !flight && !dragging && !markerFocused;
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
      host.removeEventListener('focusin', onFocusChange);
      host.removeEventListener('focusout', onFocusChange);
      layer.removeEventListener('focusout', onFocusChange);
      renderer.domElement.removeEventListener('webglcontextrestored', onRestored);
      invalidate.current = () => {};
      controls.dispose();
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
      turnBy.current = null;
    };
  }, []);

  useEffect(() => {
    const placed = [];
    live.current.points = members.map(member => {
      const home = spread(member, placed);
      placed.push(home);
      return {
        id: member.id,
        home,
        normal: home.clone(),
        position: home.clone().multiplyScalar(RADIUS + 1),
        el: markerEls.current.get(member.id),
        hidden: null,
      };
    });
    live.current.room = null;
    invalidate.current();
  }, [members]);

  // Painting the map is the costliest step, so it is skipped when the same countries are already shown
  useEffect(() => {
    const palette = PALETTES[theme] || PALETTES.light;
    const highlighted = new Set(members.map(countryOf));
    const key = `${theme}|${[...highlighted].sort().join('|')}`;
    let current = true;
    paintOcean.current?.(palette);
    if (key === painted.current) return undefined;
    loadCountries()
      .then(countries => {
        if (!current || !paintLand.current) return;
        paintLand.current(countries, highlighted, palette);
        painted.current = key;
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [members, theme]);

  // Closing the card pulls back to the full globe
  useEffect(() => {
    if (hadSelection.current && !selectedId) flyTo.current?.({});
    hadSelection.current = Boolean(selectedId);
    focusCard.current = Boolean(selectedId);
  }, [selectedId]);

  useEffect(() => {
    if (focus) flyTo.current?.(focus);
  }, [focus]);

  const onGlobeKey = event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return; // browser shortcuts, such as page zoom
    const move = {
      ArrowLeft: [-KEY_TURN, 0],
      ArrowRight: [KEY_TURN, 0],
      ArrowUp: [0, KEY_TURN],
      ArrowDown: [0, -KEY_TURN],
      '+': [0, 0, KEY_ZOOM],
      '=': [0, 0, KEY_ZOOM],
      '-': [0, 0, 1 / KEY_ZOOM],
    }[event.key];
    if (!move) return;
    event.preventDefault();
    turnBy.current?.(...move);
  };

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
        if (Math.hypot(up.clientX - clientX, up.clientY - clientY) < 6) onSelect(id);
      },
      { signal: done.signal }
    );
    // A second finger makes it a pinch. This press's own event still bubbles up to here, so it is skipped.
    window.addEventListener('pointerdown', down => down.pointerId !== event.pointerId && done.abort(), {
      signal: done.signal,
    });
    window.addEventListener('pointercancel', () => done.abort(), { signal: done.signal });
  };

  return (
    <>
      <div
        className="globe-canvas"
        ref={hostRef}
        role="application"
        tabIndex={0}
        aria-label="Globe. Arrow keys turn it, plus and minus zoom."
        onKeyDown={onGlobeKey}
      />
      <p className="globe-keys" aria-hidden="true">
        Arrow keys turn the globe. + and − zoom.
      </p>
      <div className={`markers ${intro ? 'intro' : ''}`} ref={markersRef} onPointerDown={startPress}>
        {members.map((member, index) => (
          <button
            key={member.id}
            ref={el => {
              if (el) markerEls.current.set(member.id, el);
              else markerEls.current.delete(member.id);
            }}
            className={`marker ${(country && countryOf(member) !== country) || !matchesSearch(member, query) ? 'away' : ''}`}
            data-id={member.id}
            style={{ display: 'none', '--i': index }}
            aria-label={member.name}
            aria-pressed={member.id === selectedId}
            title={member.name}
            onClick={event => event.detail === 0 && onSelect(member.id)} // keyboard; presses go through startPress
          >
            <Avatar member={member} size="pin" />
          </button>
        ))}
        <div className="member-card" ref={cardRef} style={{ visibility: 'hidden' }}>
          {children}
        </div>
      </div>
    </>
  );
}

export default Globe;
