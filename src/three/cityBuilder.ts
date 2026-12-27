import * as THREE from 'three';
import type { LatLng, Restaurant, Rider } from '../types';

export const WORLD_WIDTH = 92;
export const WORLD_DEPTH = 76;

export const CITY_BOUNDS = {
  minLat: 12.9,
  maxLat: 13.0,
  minLng: 77.575,
  maxLng: 77.695,
};

export function latLngToWorld(loc: LatLng): { x: number; z: number } {
  const nx = (loc.lng - CITY_BOUNDS.minLng) / (CITY_BOUNDS.maxLng - CITY_BOUNDS.minLng) - 0.5;
  const nz = (CITY_BOUNDS.maxLat - loc.lat) / (CITY_BOUNDS.maxLat - CITY_BOUNDS.minLat) - 0.5;
  return {
    x: nx * WORLD_WIDTH,
    z: nz * WORLD_DEPTH,
  };
}

// Deterministic pseudo-random helper so city blocks stay consistent across reloads
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(15, 23, 42, 0.42)');
  grad.addColorStop(0.55, 'rgba(15, 23, 42, 0.14)');
  grad.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createCityGroundTexture(maxAnisotropy: number, dark: boolean): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = dark ? '#1f2b3d' : '#dde3ec';
  ctx.fillRect(0, 0, size, size);

  // Fine spatial cell grid matching dispatch cells
  ctx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.16)' : 'rgba(100, 116, 139, 0.22)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(size, 0);
  ctx.moveTo(0, 0);
  ctx.lineTo(0, size);
  ctx.stroke();

  // Secondary micro street lines
  ctx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.08)' : 'rgba(100, 116, 139, 0.12)';
  ctx.lineWidth = 1;
  const step = size / 4;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(i * step, 0);
    ctx.lineTo(i * step, size);
    ctx.moveTo(0, i * step);
    ctx.lineTo(size, i * step);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(12, 10);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createBuildingFacadeTexture(maxAnisotropy: number, dark: boolean): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Keep base bright/neutral so instanceColor tints accurately without double-darkening
  ctx.fillStyle = dark ? '#bcc9da' : '#f1f4f8';
  ctx.fillRect(0, 0, size, size);

  const rows = 8;
  const cols = 4;
  const padX = 13;
  const padY = 9;
  const cellW = size / cols;
  const cellH = size / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const lit = (r * 7 + c * 13) % 4 === 0;
      ctx.fillStyle = dark
        ? lit
          ? '#fde68a'
          : '#3e516b'
        : lit
          ? '#b8cde8'
          : '#9fb0c6';
      ctx.fillRect(c * cellW + padX, r * cellH + padY, cellW - padX * 2, cellH - padY * 2);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createBuildingEmissiveTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, size, size);

  const rows = 8;
  const cols = 4;
  const padX = 13;
  const padY = 9;
  const cellW = size / cols;
  const cellH = size / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const hash = (r * 7 + c * 13) % 11;
      if (hash === 0 || hash === 4) {
        ctx.fillStyle = hash === 0 ? '#fbbf24' : '#fde68a';
        ctx.fillRect(c * cellW + padX, r * cellH + padY, cellW - padX * 2, cellH - padY * 2);
      } else if (hash === 7) {
        ctx.fillStyle = '#93c5fd';
        ctx.fillRect(c * cellW + padX, r * cellH + padY, cellW - padX * 2, cellH - padY * 2);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

const ARTERIALS: Array<Array<[number, number]>> = [
  // Inner Ring Road
  [[12.985, 77.630], [12.975, 77.640], [12.960, 77.640], [12.942, 77.630], [12.927, 77.625], [12.912, 77.642]],
  // Old Airport Road
  [[12.970, 77.592], [12.964, 77.615], [12.959, 77.638], [12.957, 77.660], [12.956, 77.685]],
  // Hosur Road corridor
  [[12.958, 77.599], [12.941, 77.612], [12.925, 77.622], [12.910, 77.628]],
  // Outer Ring Road East
  [[12.912, 77.642], [12.920, 77.662], [12.931, 77.678], [12.955, 77.685], [12.985, 77.676]],
  // MG Road -> Indiranagar 100ft
  [[12.975, 77.588], [12.975, 77.615], [12.978, 77.641], [12.982, 77.665]],
];

const PARKS: Array<{ lat: number; lng: number; w: number; d: number }> = [
  { lat: 12.976, lng: 77.592, w: 7.5, d: 5.5 }, // Cubbon-inspired park
  { lat: 12.984, lng: 77.620, w: 5.8, d: 4.0 }, // Ulsoor green/lake bank
  { lat: 12.938, lng: 77.652, w: 6.5, d: 5.0 },
  { lat: 12.922, lng: 77.606, w: 5.5, d: 4.8 },
];

export interface CitySceneAssets {
  root: THREE.Group;
  groundMat: THREE.MeshStandardMaterial;
  buildingMat: THREE.MeshStandardMaterial;
  roadMat: THREE.MeshStandardMaterial;
  laneMat: THREE.MeshBasicMaterial;
  waterMat: THREE.MeshStandardMaterial;
  parkMat: THREE.MeshStandardMaterial;
  dispose: () => void;
}

export function buildCityEnvironment(
  restaurants: Restaurant[],
  maxAnisotropy: number,
  darkMode: boolean
): CitySceneAssets {
  const root = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];

  const groundTex = createCityGroundTexture(maxAnisotropy, darkMode);
  const facadeTex = createBuildingFacadeTexture(maxAnisotropy, darkMode);
  const emissiveTex = darkMode ? createBuildingEmissiveTexture(maxAnisotropy) : null;
  disposables.push(groundTex, facadeTex);
  if (emissiveTex) disposables.push(emissiveTex);

  // Extended outdoor horizon ground plane (never boxed in an indoor void!)
  const groundGeo = new THREE.PlaneGeometry(360, 360);
  const groundMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: groundTex,
    roughness: 0.94,
    metalness: 0.02,
  });
  const ground = new THREE.Mesh(groundGeo, groundMat);
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  root.add(ground);
  disposables.push(groundGeo, groundMat);

  // Subtle decorative Ulsoor Lake water pocket
  const lakeGeo = new THREE.CircleGeometry(3.2, 24);
  const waterMat = new THREE.MeshStandardMaterial({
    color: darkMode ? 0x2563eb : 0x60a5fa,
    roughness: 0.2,
    metalness: 0.35,
  });
  const lake = new THREE.Mesh(lakeGeo, waterMat);
  lake.rotation.x = -Math.PI / 2;
  const lakePos = latLngToWorld({ lat: 12.981, lng: 77.619 });
  lake.position.set(lakePos.x, 0.025, lakePos.z);
  lake.scale.set(1.3, 0.85, 1);
  root.add(lake);
  disposables.push(lakeGeo, waterMat);

  // Urban green park pads (offset +0.02 on Y to prevent Z-fighting)
  const parkMat = new THREE.MeshStandardMaterial({
    color: darkMode ? 0x234a3a : 0xb3d9bc,
    roughness: 0.95,
    metalness: 0,
  });
  disposables.push(parkMat);

  const treeTrunkGeo = new THREE.CylinderGeometry(0.11, 0.16, 0.65, 6);
  const treeCrownGeo = new THREE.ConeGeometry(0.55, 1.35, 7);
  const treeTrunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4f3a, roughness: 0.92 });
  const treeCrownMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
  disposables.push(treeTrunkGeo, treeCrownGeo, treeTrunkMat, treeCrownMat);

  const treePositions: Array<{ x: number; z: number; scale: number; tint: number }> = [];
  const rng = mulberry32(20261227);

  for (const park of PARKS) {
    const pGeo = new THREE.BoxGeometry(park.w, 0.06, park.d);
    const mesh = new THREE.Mesh(pGeo, parkMat);
    const wp = latLngToWorld({ lat: park.lat, lng: park.lng });
    mesh.position.set(wp.x, 0.03, wp.z);
    mesh.receiveShadow = true;
    root.add(mesh);
    disposables.push(pGeo);

    for (let i = 0; i < 8; i++) {
      treePositions.push({
        x: wp.x + (rng() - 0.5) * (park.w - 1.2),
        z: wp.z + (rng() - 0.5) * (park.d - 1.2),
        scale: 0.82 + rng() * 0.42,
        tint: darkMode ? 0x2f6f4f : rng() > 0.5 ? 0x4b9463 : 0x62ab74,
      });
    }
  }

  // Scatter subtle outer grove trees around city perimeter
  for (let i = 0; i < 28; i++) {
    const angle = (i / 28) * Math.PI * 2 + rng() * 0.2;
    const rx = 50 + rng() * 14;
    const rz = 42 + rng() * 12;
    treePositions.push({
      x: Math.cos(angle) * rx,
      z: Math.sin(angle) * rz,
      scale: 0.9 + rng() * 0.55,
      tint: darkMode ? 0x295d44 : rng() > 0.5 ? 0x569b6c : 0x71b382,
    });
  }

  const trunks = new THREE.InstancedMesh(treeTrunkGeo, treeTrunkMat, treePositions.length);
  const crowns = new THREE.InstancedMesh(treeCrownGeo, treeCrownMat, treePositions.length);
  const dummy = new THREE.Object3D();
  const colorTmp = new THREE.Color();

  treePositions.forEach((t, idx) => {
    dummy.position.set(t.x, 0.32 * t.scale, t.z);
    dummy.scale.set(t.scale, t.scale, t.scale);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.updateMatrix();
    trunks.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(t.x, 1.05 * t.scale, t.z);
    dummy.updateMatrix();
    crowns.setMatrixAt(idx, dummy.matrix);
    colorTmp.setHex(t.tint);
    crowns.setColorAt(idx, colorTmp);
  });
  trunks.instanceMatrix.needsUpdate = true;
  crowns.instanceMatrix.needsUpdate = true;
  if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
  trunks.computeBoundingSphere();
  crowns.computeBoundingSphere();
  root.add(trunks, crowns);

  // Arterial raised roads (clean Box segments aligned strictly along yaw Y)
  const roadMat = new THREE.MeshStandardMaterial({
    color: darkMode ? 0x334155 : 0x435166,
    roughness: 0.88,
    metalness: 0.04,
  });
  const laneMat = new THREE.MeshBasicMaterial({
    color: darkMode ? 0x94a3b8 : 0xdbe4ee,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  disposables.push(roadMat, laneMat);

  const roadSamples: Array<{ x: number; z: number }> = [];
  for (const chain of ARTERIALS) {
    for (let i = 0; i < chain.length - 1; i++) {
      const a = latLngToWorld({ lat: chain[i][0], lng: chain[i][1] });
      const b = latLngToWorld({ lat: chain[i + 1][0], lng: chain[i + 1][1] });
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      const angle = Math.atan2(dx, dz);

      const segGeo = new THREE.BoxGeometry(1.65, 0.08, len + 0.9);
      const seg = new THREE.Mesh(segGeo, roadMat);
      seg.position.set((a.x + b.x) / 2, 0.04, (a.z + b.z) / 2);
      seg.rotation.y = angle;
      seg.receiveShadow = true;
      root.add(seg);
      disposables.push(segGeo);

      // Use BoxGeometry with identical Y rotation so center stripes lock perfectly to road axis
      const laneGeo = new THREE.BoxGeometry(0.13, 0.02, Math.max(0.2, len - 0.15));
      const lane = new THREE.Mesh(laneGeo, laneMat);
      lane.position.set((a.x + b.x) / 2, 0.085, (a.z + b.z) / 2);
      lane.rotation.y = angle;
      root.add(lane);
      disposables.push(laneGeo);

      const steps = Math.max(2, Math.ceil(len / 2.2));
      for (let s = 0; s <= steps; s++) {
        roadSamples.push({ x: a.x + (dx * s) / steps, z: a.z + (dz * s) / steps });
      }
    }
  }

  // Instanced architectural city buildings avoiding roads, parks, lake, and restaurant footprints
  const restWorld = restaurants.map((r) => latLngToWorld(r.location));
  const parkWorld = PARKS.map((p) => ({ ...latLngToWorld({ lat: p.lat, lng: p.lng }), w: p.w, d: p.d }));

  const buildingSpecs: Array<{ x: number; z: number; w: number; d: number; h: number; tint: number }> = [];
  const paletteLight = [0xf5f6f8, 0xe8edf3, 0xdce4ee, 0xedf0f4, 0xd1dce8];
  const paletteDark = [0x64748b, 0x52657d, 0x71859e, 0x475970];

  for (let gx = -40; gx <= 40; gx += 4.3) {
    for (let gz = -32; gz <= 32; gz += 4.3) {
      if (rng() < 0.28) continue;
      const x = gx + (rng() - 0.5) * 1.3;
      const z = gz + (rng() - 0.5) * 1.3;

      if (Math.hypot(x - lakePos.x, z - lakePos.z) < 4.8) continue;
      if (parkWorld.some((p) => Math.abs(x - p.x) < p.w / 2 + 1.5 && Math.abs(z - p.z) < p.d / 2 + 1.5)) continue;
      if (restWorld.some((r) => Math.hypot(x - r.x, z - r.z) < 3.6)) continue;
      if (roadSamples.some((s) => Math.hypot(x - s.x, z - s.z) < 2.2)) continue;

      // Taller urban core near MG Road / Indiranagar center, lower residential toward edges
      const centerDist = Math.hypot(x + 4, z + 6);
      const isTower = centerDist < 16 && rng() > 0.72;
      const h = isTower ? 4.8 + rng() * 5.2 : 1.0 + rng() * 2.8;
      const w = 1.6 + rng() * 1.5;
      const d = 1.6 + rng() * 1.5;
      const pal = darkMode ? paletteDark : paletteLight;

      buildingSpecs.push({
        x,
        z,
        w,
        d,
        h,
        tint: pal[Math.floor(rng() * pal.length)],
      });
    }
  }

  const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const buildingMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: facadeTex,
    emissive: darkMode ? new THREE.Color(0xffffff) : new THREE.Color(0x000000),
    emissiveMap: emissiveTex,
    emissiveIntensity: darkMode ? 0.92 : 0,
    roughness: 0.74,
    metalness: 0.08,
  });
  disposables.push(unitBoxGeo, buildingMat);

  const buildings = new THREE.InstancedMesh(unitBoxGeo, buildingMat, buildingSpecs.length);
  buildings.castShadow = true;
  buildings.receiveShadow = true;
  buildingSpecs.forEach((b, idx) => {
    dummy.position.set(b.x, b.h / 2, b.z);
    dummy.scale.set(b.w, b.h, b.d);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    buildings.setMatrixAt(idx, dummy.matrix);
    colorTmp.setHex(b.tint);
    buildings.setColorAt(idx, colorTmp);
  });
  buildings.instanceMatrix.needsUpdate = true;
  if (buildings.instanceColor) buildings.instanceColor.needsUpdate = true;
  buildings.computeBoundingSphere();
  root.add(buildings);

  // Subtle architectural roof trim cap on tall buildings for silhouette craft
  const roofGeo = new THREE.BoxGeometry(1, 0.22, 1);
  const roofMat = new THREE.MeshStandardMaterial({
    color: darkMode ? 0x64748b : 0xb8c5d6,
    roughness: 0.52,
    metalness: 0.24,
  });
  const tallOnes = buildingSpecs.filter((b) => b.h > 4.2);
  if (tallOnes.length > 0) {
    const roofs = new THREE.InstancedMesh(roofGeo, roofMat, tallOnes.length);
    tallOnes.forEach((b, idx) => {
      dummy.position.set(b.x, b.h + 0.11, b.z);
      dummy.scale.set(b.w * 0.76, 1, b.d * 0.76);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      roofs.setMatrixAt(idx, dummy.matrix);
    });
    roofs.instanceMatrix.needsUpdate = true;
    roofs.computeBoundingSphere();
    root.add(roofs);
  }
  disposables.push(roofGeo, roofMat);

  return {
    root,
    groundMat,
    buildingMat,
    roadMat,
    laneMat,
    waterMat,
    parkMat,
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}

/**
 * Composite 6-part 3D Restaurant Kiosk landmark (grounded bottom-center pivot).
 */
export function createRestaurantGroup(
  restaurant: Restaurant,
  shadowTex: THREE.CanvasTexture
): THREE.Group {
  const group = new THREE.Group();
  group.userData = { kind: 'restaurant', id: restaurant.id };

  // Soft contact shadow
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(4.4, 4.4),
    new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, opacity: 0.5, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.025;
  group.add(shadow);

  // 1. Stone plinth base
  const plinth = new THREE.Mesh(
    new THREE.BoxGeometry(2.6, 0.25, 2.2),
    new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.85, metalness: 0.05 })
  );
  plinth.position.y = 0.125;
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  group.add(plinth);

  // 2. Main restaurant body
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(2.1, 1.3, 1.7),
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.72, metalness: 0.04 })
  );
  body.position.y = 0.9;
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  // 3. Glass storefront band
  const storefront = new THREE.Mesh(
    new THREE.BoxGeometry(2.14, 0.45, 1.74),
    new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.35,
      roughness: 0.2,
      metalness: 0.4,
    })
  );
  storefront.position.y = 0.62;
  group.add(storefront);

  // 4. Tomato crimson overhanging awning roof
  const roof = new THREE.Mesh(
    new THREE.BoxGeometry(2.55, 0.32, 2.15),
    new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.48, metalness: 0.14 })
  );
  roof.position.y = 1.71;
  roof.castShadow = true;
  group.add(roof);

  // 5. Beacon mast stem
  const mast = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05, 0.06, 1.5, 8),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35, metalness: 0.75 })
  );
  mast.position.y = 2.6;
  group.add(mast);

  // 6. Floating crimson sign sphere
  const orb = new THREE.Mesh(
    new THREE.SphereGeometry(0.32, 16, 12),
    new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0xdc2626,
      emissiveIntensity: 0.65,
      roughness: 0.25,
      metalness: 0.1,
    })
  );
  orb.position.y = 3.4;
  group.add(orb);

  const wp = latLngToWorld(restaurant.location);
  group.position.set(wp.x, 0, wp.z);
  return group;
}

export function riderColorHex(rider: Rider): number {
  if (rider.status === 'OFFLINE' || rider.isStale) return 0x94a3b8;
  if (rider.status === 'BUSY') return 0xd97706;
  if (rider.activeOrderIds.length > 0) return 0x2563eb;
  return 0x16a34a;
}

/**
 * Composite 8-part 3D Delivery Scooter Rider (grounded bottom-center pivot, facing +Z).
 */
export function createRiderGroup(
  rider: Rider,
  shadowTex: THREE.CanvasTexture
): { group: THREE.Group; boxMat: THREE.MeshStandardMaterial; ringMesh: THREE.Mesh } {
  const group = new THREE.Group();
  group.userData = { kind: 'rider', id: rider.id };

  // Contact shadow disc
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(2.3, 2.3),
    new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, opacity: 0.55, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.03;
  group.add(shadow);

  // Selection ring (hidden unless selected)
  const ringMesh = new THREE.Mesh(
    new THREE.RingGeometry(1.15, 1.48, 28),
    new THREE.MeshBasicMaterial({ color: 0xdc2626, side: THREE.DoubleSide })
  );
  ringMesh.rotation.x = -Math.PI / 2;
  ringMesh.position.y = 0.05;
  ringMesh.visible = false;
  group.add(ringMesh);

  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.9, metalness: 0.05 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.3, metalness: 0.6 });
  const boxMat = new THREE.MeshStandardMaterial({
    color: riderColorHex(rider),
    emissive: riderColorHex(rider),
    emissiveIntensity: 0.18,
    roughness: 0.38,
    metalness: 0.12,
  });

  // Wheels
  const wheelGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.18, 12);
  wheelGeo.rotateZ(Math.PI / 2);
  const fWheel = new THREE.Mesh(wheelGeo, wheelMat);
  fWheel.position.set(0, 0.24, 0.56);
  const rWheel = new THREE.Mesh(wheelGeo, wheelMat);
  rWheel.position.set(0, 0.24, -0.52);
  group.add(fWheel, rWheel);

  // Scooter deck / body
  const deck = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.3, 1.2), frameMat);
  deck.position.set(0, 0.42, 0.0);
  deck.castShadow = true;
  group.add(deck);

  // Front fairing + handlebar
  const fairing = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.62, 0.26), frameMat);
  fairing.position.set(0, 0.78, 0.45);
  fairing.rotation.x = -0.18;
  group.add(fairing);

  // Headlight accent
  const headlight = new THREE.Mesh(
    new THREE.SphereGeometry(0.11, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0xfef08a })
  );
  headlight.position.set(0, 0.82, 0.6);
  group.add(headlight);

  // Insulated delivery cargo box (status-coded color)
  const cargoBox = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.68, 0.68), boxMat);
  cargoBox.position.set(0, 0.92, -0.46);
  cargoBox.castShadow = true;
  group.add(cargoBox);

  // Rider torso
  const torso = new THREE.Mesh(
    new THREE.CylinderGeometry(0.2, 0.25, 0.66, 10),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.75, metalness: 0.05 })
  );
  torso.position.set(0, 0.96, 0.04);
  group.add(torso);

  // Rider helmet + glossy visor
  const helmet = new THREE.Mesh(
    new THREE.SphereGeometry(0.24, 12, 10),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.22, metalness: 0.15 })
  );
  helmet.position.set(0, 1.48, 0.06);
  group.add(helmet);

  // Invisible larger proxy cylinder for effortless mobile tap & desktop raycasting
  const hitbox = new THREE.Mesh(
    new THREE.CylinderGeometry(1.15, 1.15, 2.2, 8),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitbox.position.y = 1.1;
  hitbox.userData = { kind: 'rider', id: rider.id };
  hitbox.layers.set(1);
  group.add(hitbox);

  // Scale slightly for crisp aerial city visibility
  group.scale.setScalar(1.25);

  const wp = latLngToWorld(rider.location);
  group.position.set(wp.x, 0.06, wp.z);
  return { group, boxMat, ringMesh };
}

/**
 * 3D Customer Drop-Off Pin marker (3 parts + hitbox on layer 1).
 */
export function createDropoffPin(orderId: string, loc: LatLng, isSelected: boolean): THREE.Group {
  const group = new THREE.Group();
  group.userData = { kind: 'order', id: orderId };

  const color = isSelected ? 0xdc2626 : 0x475569;
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(isSelected ? 0.65 : 0.4, isSelected ? 1.0 : 0.65, 20),
    new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.08;
  group.add(ring);

  const stem = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.06, isSelected ? 2.4 : 1.5, 8),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.6 })
  );
  stem.position.y = isSelected ? 1.2 : 0.75;
  group.add(stem);

  const head = new THREE.Mesh(
    new THREE.SphereGeometry(isSelected ? 0.48 : 0.28, 14, 10),
    new THREE.MeshStandardMaterial({
      color,
      emissive: isSelected ? 0xdc2626 : 0x000000,
      emissiveIntensity: isSelected ? 0.55 : 0,
      roughness: 0.28,
      metalness: 0.1,
    })
  );
  head.position.y = isSelected ? 2.55 : 1.6;
  group.add(head);

  const hitbox = new THREE.Mesh(
    new THREE.CylinderGeometry(1.1, 1.1, 3.0, 8),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hitbox.position.y = 1.5;
  hitbox.userData = { kind: 'order', id: orderId };
  hitbox.layers.set(1);
  group.add(hitbox);

  const wp = latLngToWorld(loc);
  group.position.set(wp.x, 0, wp.z);
  return group;
}

/**
 * Elevated 3D parabolic route curve connecting two world points cleanly over buildings.
 */
export function createRouteArc(
  from: LatLng,
  to: LatLng,
  color: number,
  radius: number,
  peakHeight: number
): THREE.Mesh {
  const a = latLngToWorld(from);
  const b = latLngToWorld(to);
  const midX = (a.x + b.x) / 2;
  const midZ = (a.z + b.z) / 2;
  const dist = Math.hypot(b.x - a.x, b.z - a.z);
  const peak = Math.min(peakHeight, 1.2 + dist * 0.16);

  const curve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(a.x, 0.5, a.z),
    new THREE.Vector3(midX, peak, midZ),
    new THREE.Vector3(b.x, 0.5, b.z)
  );
  const geo = new THREE.TubeGeometry(curve, 20, radius, 6, false);
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: radius > 0.14 ? 0.92 : 0.65 });
  return new THREE.Mesh(geo, mat);
}
