import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Avatar } from './MemberCard';

const RADIUS = 100;
const FIT_DISTANCE = 340; // globe fills about 80% of the stage height
const DOT_STEP = 1.2; // degrees between land dots
const MIN_GAP = 1.5; // degrees between markers that share a city
const START = { lat: 28, lng: -35 };
const BASE = import.meta.env.BASE_URL;

const OCEAN = '#EAF7FD';
const OCEAN_RIM = '#BDE5F6';
const LAND = '#111827';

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

// Samples the land mask (dark = land) on an even grid of dots
function landDots(image) {
  const W = 1024;
  const H = 512;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, W, H);
  const pixels = ctx.getImageData(0, 0, W, H).data;

  const positions = [];
  for (let lat = -90 + DOT_STEP / 2; lat < 90; lat += DOT_STEP) {
    const count = Math.max(1, Math.round((360 / DOT_STEP) * Math.cos((lat * Math.PI) / 180)));
    for (let i = 0; i < count; i++) {
      const lng = -180 + ((i + 0.5) * 360) / count;
      const px = Math.min(W - 1, Math.floor(((lng + 180) / 360) * W));
      const py = Math.min(H - 1, Math.floor(((90 - lat) / 180) * H));
      if (pixels[(py * W + px) * 4] <= 100) {
        const v = toVector(lat, lng, RADIUS + 0.3);
        positions.push(v.x, v.y, v.z);
      }
    }
  }
  return new Float32Array(positions);
}

// Land dots shrink and fade toward the rim, so the edge stays light
function dotMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      color: { value: new THREE.Color(LAND) },
      size: { value: 1.1 },
      scale: { value: 1 },
    },
    vertexShader: `
      uniform float size;
      uniform float scale;
      varying float vFacing;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vec3 normal = normalize(normalMatrix * normalize(position));
        vFacing = max(dot(normal, normalize(-mv.xyz)), 0.0);
        gl_PointSize = size * scale / -mv.z * mix(0.5, 1.0, sqrt(vFacing));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 color;
      varying float vFacing;
      void main() {
        float round = 1.0 - smoothstep(0.4, 0.5, length(gl_PointCoord - 0.5));
        float alpha = round * smoothstep(0.0, 0.3, vFacing);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(color, alpha);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
  });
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

function Globe({ members, selectedId, onSelect, autoRotate, focus, children }) {
  const hostRef = useRef(null);
  const cardRef = useRef(null);
  const markersRef = useRef(null);
  const markerEls = useRef(new Map());
  const live = useRef({ points: [], selectedId: null, autoRotate: false });
  const flyTo = useRef(null);

  useEffect(() => {
    live.current.selectedId = selectedId;
    live.current.autoRotate = autoRotate;
  });

  useEffect(() => {
    const host = hostRef.current;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 1, 2000);
    camera.position.copy(toVector(START.lat, START.lng, FIT_DISTANCE));

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = false;
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.rotateSpeed = 0.5;
    controls.autoRotateSpeed = 0.4;

    // Ocean: flat pale blue that deepens slightly toward the rim
    const ocean = new THREE.Mesh(
      new THREE.SphereGeometry(RADIUS, 96, 48),
      new THREE.ShaderMaterial({
        uniforms: {
          center: { value: new THREE.Color(OCEAN) },
          rim: { value: new THREE.Color(OCEAN_RIM) },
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

    const dots = new THREE.Points(new THREE.BufferGeometry(), dotMaterial());
    scene.add(dots);

    let disposed = false;
    const mask = new Image();
    mask.onload = () => {
      if (disposed) return;
      dots.geometry.setAttribute('position', new THREE.BufferAttribute(landDots(mask), 3));
    };
    mask.src = `${BASE}earth_specular.png`;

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
      dots.material.uniforms.scale.value =
        (height * renderer.getPixelRatio()) / (2 * Math.tan((camera.fov * Math.PI) / 360));

      // Narrow stages pull the camera back so the globe still fits
      const nextFit = FIT_DISTANCE / Math.min(1, camera.aspect);
      camera.position.multiplyScalar(nextFit / fit);
      fit = nextFit;
      controls.minDistance = fit * 0.5;
      controls.maxDistance = fit * 1.25;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    // Flights turn the globe in latitude and longitude, so it stays upright
    let flight = null;
    let dragging = false;
    const spherical = new THREE.Spherical();

    flyTo.current = ({ lat, lng, zoom }) => {
      const from = new THREE.Spherical().setFromVector3(camera.position);
      const to = new THREE.Spherical().setFromVector3(toVector(lat, lng, zoom ? fit * 0.82 : fit));
      const turn = ((((to.theta - from.theta + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
      flight = { from, to, turn, start: performance.now(), duration: reducedMotion ? 1 : 900 };
    };

    controls.addEventListener('start', () => {
      dragging = true;
      flight = null;
    });
    controls.addEventListener('end', () => {
      dragging = false;
    });

    const projected = new THREE.Vector3();

    const placeOverlay = () => {
      const state = live.current;
      const distance = camera.position.length();
      const horizon = RADIUS / distance;
      let selected = null;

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
        point.el.style.opacity = opacity;
        point.el.style.transform = `translate3d(${point.x}px, ${point.y}px, 0)`;
        if (point.id === state.selectedId) selected = point;
      }

      const card = cardRef.current;
      if (!card) return;
      if (!selected) {
        card.style.visibility = 'hidden';
        return;
      }
      const x = clamp(selected.x - card.offsetWidth / 2, 8, width - card.offsetWidth - 8);
      const above = selected.y - card.offsetHeight - 24;
      const y = above < 8 ? selected.y + 24 : above;
      card.style.visibility = 'visible';
      card.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    };

    let raf;
    const frame = now => {
      raf = requestAnimationFrame(frame);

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

      const state = live.current;
      // A marker holding keyboard focus must not rotate out of view
      const markerFocused = markersRef.current?.contains(document.activeElement);
      controls.autoRotate =
        state.autoRotate && !state.selectedId && !flight && !dragging && !markerFocused;
      controls.update();
      renderer.render(scene, camera);
      placeOverlay();
    };
    raf = requestAnimationFrame(frame);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      controls.dispose();
      ocean.geometry.dispose();
      ocean.material.dispose();
      dots.geometry.dispose();
      dots.material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      flyTo.current = null;
    };
  }, []);

  useEffect(() => {
    const placed = [];
    live.current.points = members.map(member => {
      const normal = spread(member, placed);
      placed.push(normal);
      return {
        id: member.id,
        normal,
        position: normal.clone().multiplyScalar(RADIUS + 1),
        el: markerEls.current.get(member.id),
        hidden: null,
      };
    });
  }, [members]);

  useEffect(() => {
    if (focus) flyTo.current?.(focus);
  }, [focus]);

  // Markers sit above the canvas, so pass their wheel events down to zoom
  const forwardWheel = event => {
    hostRef.current.querySelector('canvas')?.dispatchEvent(new WheelEvent('wheel', event.nativeEvent));
  };

  return (
    <>
      <div className="globe-canvas" ref={hostRef} />
      <div className="markers" ref={markersRef} onWheel={forwardWheel}>
        {members.map(member => (
          <button
            key={member.id}
            ref={el => {
              if (el) markerEls.current.set(member.id, el);
              else markerEls.current.delete(member.id);
            }}
            className="marker"
            style={{ display: 'none' }}
            aria-label={member.name}
            aria-pressed={member.id === selectedId}
            title={member.name}
            onClick={() => onSelect(member.id)}
          >
            <Avatar member={member} size="pin" />
          </button>
        ))}
        <div className="member-card" ref={cardRef} style={{ visibility: 'hidden' }} aria-live="polite">
          {children}
        </div>
      </div>
    </>
  );
}

export default Globe;
