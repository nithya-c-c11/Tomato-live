import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Eye, Layers, Moon, Sun, Crosshair } from 'lucide-react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  buildCityEnvironment,
  createContactShadowTexture,
  createDropoffPin,
  createRestaurantGroup,
  createRiderGroup,
  createRouteArc,
  latLngToWorld,
  riderColorHex,
  type CitySceneAssets,
} from '../three/cityBuilder';
import type { Order, Restaurant, Rider } from '../types';

interface CityMap3DProps {
  restaurants: Restaurant[];
  riders: Rider[];
  orders: Order[];
  selectedOrderId: string | null;
  selectedRiderId: string | null;
  onSelectOrder: (orderId: string | null) => void;
  onSelectRider: (riderId: string | null) => void;
  onSwitchTo2D?: () => void;
}

type CameraPreset = 'isometric' | 'top' | 'follow';

const PRESET_VIEWS: Record<'isometric' | 'top', { pos: [number, number, number]; target: [number, number, number] }> = {
  isometric: { pos: [0, 52, 62], target: [0, 0, 2] },
  top: { pos: [0, 86, 8], target: [0, 0, 0] },
};

// Scratch objects reused every frame (zero GC inside animation loop)
const _targetPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export function CityMap3D({
  restaurants,
  riders,
  orders,
  selectedOrderId,
  selectedRiderId,
  onSelectOrder,
  onSelectRider,
  onSwitchTo2D,
}: CityMap3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [preset, setPreset] = useState<CameraPreset>('isometric');
  const [darkMode, setDarkMode] = useState(false);
  const [dockOpen, setDockOpen] = useState(true);
  const [contextLost, setContextLost] = useState(false);

  const dataRef = useRef({
    restaurants,
    riders,
    orders,
    selectedOrderId,
    selectedRiderId,
    preset,
    darkMode,
  });
  const callbacksRef = useRef({ onSelectOrder, onSelectRider });
  const cameraGoalRef = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);

  dataRef.current = { restaurants, riders, orders, selectedOrderId, selectedRiderId, preset, darkMode };
  callbacksRef.current = { onSelectOrder, onSelectRider };

  // Trigger smooth camera move when preset changes
  useEffect(() => {
    if (preset === 'isometric' || preset === 'top') {
      const cfg = PRESET_VIEWS[preset];
      cameraGoalRef.current = {
        pos: new THREE.Vector3(...cfg.pos),
        target: new THREE.Vector3(...cfg.target),
      };
    }
  }, [preset]);

  // Keyboard shortcut 'H' to toggle bottom control dock
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'h' || e.key === 'H') setDockOpen((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setContextLost(true);
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.98;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.touchAction = 'none';
    renderer.domElement.setAttribute('aria-label', 'Interactive 3D city dispatch scene');

    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const bgLight = new THREE.Color(0xe2e8f0);
    const bgDark = new THREE.Color(0x162033);
    scene.background = bgLight.clone();
    scene.fog = new THREE.Fog(0xe2e8f0, 94, 210);

    const rect = container.getBoundingClientRect();
    const width = Math.max(240, rect.width);
    const height = Math.max(240, rect.height);
    renderer.setSize(width, height, false);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.5, 320);
    camera.position.set(...PRESET_VIEWS.isometric.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...PRESET_VIEWS.isometric.target);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.enablePan = true;
    controls.enableZoom = true;
    controls.enableRotate = true;
    controls.minDistance = 16;
    controls.maxDistance = 128;
    controls.maxPolarAngle = Math.PI / 2 - 0.12;
    controls.update();

    // Stop scripted camera glide as soon as user interacts
    const onControlStart = () => {
      cameraGoalRef.current = null;
    };
    controls.addEventListener('start', onControlStart);

    // Procedural Studio Environment Map for crisp PBR metal & glass reflections
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    // Balanced 3-point warm/cool outdoor lighting rig (single shadow caster)
    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x64748b, 0.72);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff1d6, 1.25);
    keyLight.position.set(42, 68, 36);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -56;
    keyLight.shadow.camera.right = 56;
    keyLight.shadow.camera.top = 48;
    keyLight.shadow.camera.bottom = -48;
    keyLight.shadow.camera.near = 10;
    keyLight.shadow.camera.far = 160;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.42);
    rimLight.position.set(-45, 34, -40);
    scene.add(rimLight);

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const shadowTex = createContactShadowTexture();

    let cityAssets: CitySceneAssets = buildCityEnvironment(
      dataRef.current.restaurants,
      maxAniso,
      dataRef.current.darkMode
    );
    scene.add(cityAssets.root);

    let lastDark = dataRef.current.darkMode;

    // Restaurants container
    const restGroup = new THREE.Group();
    scene.add(restGroup);
    const syncedRestIds = new Set<string>();

    // Dynamic rider meshes map
    const riderEntries = new Map<
      string,
      {
        group: THREE.Group;
        boxMat: THREE.MeshStandardMaterial;
        ringMesh: THREE.Mesh;
        x: number;
        z: number;
        yaw: number;
      }
    >();
    const ridersRoot = new THREE.Group();
    scene.add(ridersRoot);

    // Dynamic orders overlay (routes + drop-off pins rebuilt cleanly only when order state changes)
    const routesRoot = new THREE.Group();
    scene.add(routesRoot);
    let lastRoutesSignature = '';

    // Raycasting setup (dedicated layer 1 proxy hitboxes)
    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(1);
    const pointerNdc = new THREE.Vector2();
    let pointerDownPos = { x: 0, y: 0 };

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
    };

    const onPointerUp = (e: PointerEvent) => {
      // Ignore camera orbit drags
      if (Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y) > 7) return;
      const r = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((e.clientX - r.left) / r.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - r.top) / r.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);

      const hits = raycaster.intersectObjects([...ridersRoot.children, ...routesRoot.children], true);
      if (hits.length > 0) {
        const hitData = hits[0].object.userData as { kind?: string; id?: string };
        if (hitData.kind === 'rider' && hitData.id) {
          callbacksRef.current.onSelectRider(hitData.id);
          const rider = dataRef.current.riders.find((x) => x.id === hitData.id);
          if (rider && rider.activeOrderIds.length > 0) {
            callbacksRef.current.onSelectOrder(rider.activeOrderIds[0]);
          }
          return;
        }
        if (hitData.kind === 'order' && hitData.id) {
          callbacksRef.current.onSelectOrder(hitData.id);
          const ord = dataRef.current.orders.find((x) => x.id === hitData.id);
          if (ord) callbacksRef.current.onSelectRider(ord.assignedRiderId);
          return;
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const onLost = (e: Event) => {
      e.preventDefault();
      setContextLost(true);
    };
    const onRestored = () => {
      setContextLost(false);
    };
    renderer.domElement.addEventListener('webglcontextlost', onLost);
    renderer.domElement.addEventListener('webglcontextrestored', onRestored);

    const onResize = () => {
      const box = container.getBoundingClientRect();
      const nw = Math.max(240, box.width);
      const nh = Math.max(240, box.height);
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh, false);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(container);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const syncScene = (dt: number) => {
      const { restaurants: rests, riders: curRiders, orders: curOrders, selectedOrderId: selOrd, selectedRiderId: selRid, preset: curPreset, darkMode: curDark } = dataRef.current;

      // Handle Day / Dusk theme swap cleanly
      if (curDark !== lastDark) {
        lastDark = curDark;
        scene.remove(cityAssets.root);
        cityAssets.dispose();
        cityAssets = buildCityEnvironment(rests, maxAniso, curDark);
        scene.add(cityAssets.root);
        scene.background = (curDark ? bgDark : bgLight).clone();
        scene.fog = new THREE.Fog(curDark ? 0x162033 : 0xe2e8f0, 94, 212);
        hemiLight.color.setHex(curDark ? 0x93b0d6 : 0xdbeafe);
        hemiLight.groundColor.setHex(curDark ? 0x1e293b : 0x64748b);
        hemiLight.intensity = curDark ? 0.92 : 0.72;
        keyLight.color.setHex(curDark ? 0xfcd34d : 0xfff1d6);
        keyLight.intensity = curDark ? 0.95 : 1.25;
        rimLight.color.setHex(curDark ? 0x60a5fa : 0x93c5fd);
        rimLight.intensity = curDark ? 0.72 : 0.42;
      }

      // Add restaurants once
      if (syncedRestIds.size !== rests.length) {
        restGroup.clear();
        syncedRestIds.clear();
        for (const r of rests) {
          restGroup.add(createRestaurantGroup(r, shadowTex));
          syncedRestIds.add(r.id);
        }
      }

      // Sync riders smoothly
      const seenRiders = new Set<string>();
      for (const r of curRiders) {
        seenRiders.add(r.id);
        const wp = latLngToWorld(r.location);
        let entry = riderEntries.get(r.id);
        if (!entry) {
          const built = createRiderGroup(r, shadowTex);
          ridersRoot.add(built.group);
          entry = {
            ...built,
            x: wp.x,
            z: wp.z,
            yaw: ((r.headingDeg ?? 0) * Math.PI) / 180,
          };
          riderEntries.set(r.id, entry);
        }

        const lerpFactor = 1 - Math.exp(-4.5 * Math.min(0.1, dt));
        const dx = wp.x - entry.x;
        const dz = wp.z - entry.z;
        entry.x += dx * lerpFactor;
        entry.z += dz * lerpFactor;
        entry.group.position.set(entry.x, 0.06, entry.z);

        const targetYaw =
          Math.hypot(dx, dz) > 0.04
            ? Math.atan2(dx, dz)
            : ((r.headingDeg ?? 0) * Math.PI) / 180;
        let diff = targetYaw - entry.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        entry.yaw += diff * Math.min(1, lerpFactor * 1.4);
        entry.group.rotation.y = entry.yaw;

        const hex = riderColorHex(r);
        entry.boxMat.color.setHex(hex);
        entry.boxMat.emissive.setHex(hex);
        entry.ringMesh.visible = r.id === selRid || (selOrd !== null && r.activeOrderIds.includes(selOrd));
      }
      for (const [id, entry] of riderEntries) {
        if (!seenRiders.has(id)) {
          ridersRoot.remove(entry.group);
          riderEntries.delete(id);
        }
      }

      // Rebuild active route arcs & drop-off pins when state/selection changes
      const activeOrders = curOrders.filter(
        (o) => o.status === 'READY' || o.status === 'DISPATCHING' || o.status === 'ASSIGNED' || o.status === 'PICKED_UP'
      );
      const sig = activeOrders
        .map((o) => `${o.id}:${o.status}:${o.assignedRiderId}:${o.updatedAt}`)
        .join('|') + `::${selOrd ?? ''}`;

      if (sig !== lastRoutesSignature) {
        lastRoutesSignature = sig;
        while (routesRoot.children.length > 0) {
          const child = routesRoot.children[0];
          routesRoot.remove(child);
        }
        for (const o of activeOrders) {
          const isSel = o.id === selOrd;
          routesRoot.add(createDropoffPin(o.id, o.dropoffLocation, isSel));
          const assignedRider = o.assignedRiderId ? curRiders.find((r) => r.id === o.assignedRiderId) : undefined;

          if (assignedRider && o.status === 'ASSIGNED') {
            routesRoot.add(
              createRouteArc(assignedRider.location, o.pickupLocation, isSel ? 0xdc2626 : 0x64748b, isSel ? 0.2 : 0.1, 4.5)
            );
            routesRoot.add(
              createRouteArc(o.pickupLocation, o.dropoffLocation, isSel ? 0xf87171 : 0x94a3b8, isSel ? 0.13 : 0.07, 6.2)
            );
          } else if (assignedRider && o.status === 'PICKED_UP') {
            routesRoot.add(
              createRouteArc(assignedRider.location, o.dropoffLocation, isSel ? 0x16a34a : 0x4ade80, isSel ? 0.22 : 0.11, 5.4)
            );
          } else if (isSel) {
            routesRoot.add(createRouteArc(o.pickupLocation, o.dropoffLocation, 0xdc2626, 0.16, 6.2));
          }
        }
      }

      // Smooth damped camera preset or follow-rider tracking
      if (curPreset === 'follow') {
        const targetRider =
          (selRid ? curRiders.find((r) => r.id === selRid) : undefined) ??
          (selOrd
            ? curRiders.find((r) => r.activeOrderIds.includes(selOrd))
            : undefined) ??
          curRiders.find((r) => r.activeOrderIds.length > 0) ??
          curRiders[0];
        if (targetRider) {
          const ent = riderEntries.get(targetRider.id);
          const tx = ent ? ent.x : latLngToWorld(targetRider.location).x;
          const tz = ent ? ent.z : latLngToWorld(targetRider.location).z;
          _targetLook.set(tx, 1.0, tz);
          _targetPos.set(tx + 16, 20, tz + 22);
          const damp = 1 - Math.exp(-3.2 * Math.min(0.1, dt));
          controls.target.lerp(_targetLook, damp);
          camera.position.lerp(_targetPos, damp);
        }
      } else if (cameraGoalRef.current) {
        const damp = 1 - Math.exp(-4.5 * Math.min(0.1, dt));
        camera.position.lerp(cameraGoalRef.current.pos, damp);
        controls.target.lerp(cameraGoalRef.current.target, damp);
        if (camera.position.distanceTo(cameraGoalRef.current.pos) < 0.25) {
          cameraGoalRef.current = null;
        }
      }
    };

    let frameId = 0;
    let disposed = false;
    let prevTime = performance.now();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (!gl || typeof gl.fenceSync !== 'function') {
        frameId = window.setTimeout(cb, 120);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 6);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 90);
        }
      };
      frameId = window.setTimeout(poll, 6);
    }

    function tick() {
      if (disposed) return;
      const now = performance.now();
      const dt = Math.min(0.1, (now - prevTime) / 1000);
      prevTime = now;

      syncScene(dt);
      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      ro.disconnect();
      controls.removeEventListener('start', onControlStart);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('webglcontextlost', onLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onRestored);
      cityAssets.dispose();
      shadowTex.dispose();
      renderer.dispose();
    };
  }, []);

  if (contextLost) {
    return (
      <div className="flex h-full min-h-[420px] flex-col items-center justify-center gap-3 bg-slate-100 p-6 text-center">
        <p className="text-sm font-medium text-slate-800">WebGL 3D view is unavailable on this browser.</p>
        {onSwitchTo2D && (
          <button
            type="button"
            onClick={onSwitchTo2D}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
          >
            Switch to 2D Map
          </button>
        )}
      </div>
    );
  }

  return (
    <div className={`relative h-full min-h-[420px] w-full overflow-hidden rounded-b-xl ${darkMode ? 'bg-[#162033]' : 'bg-[#e2e8f0]'}`}>
      {/* Isolated WebGL mount container */}
      <div ref={mountRef} data-testid="city-dispatch-3d" className="h-full w-full cursor-grab active:cursor-grabbing" />

      {/* Minimal static legend (solid bg, no backdrop-filter over WebGL!) */}
      <div
        className={`pointer-events-none absolute top-3 left-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-2.5 py-1 text-[11px] shadow-xs ${
          darkMode
            ? 'border-slate-700 bg-slate-900/92 text-slate-200'
            : 'border-slate-200 bg-white/95 text-slate-600'
        }`}
      >
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-emerald-600" />
          Free
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-blue-600" />
          Carrying
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-amber-600" />
          Full
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 bg-red-600" />
          Restaurant
        </span>
      </div>

      {/* Collapsible bottom control dock (solid translucent rgba — no backdrop-blur) */}
      <div className="pointer-events-none absolute inset-x-0 bottom-3 flex flex-col items-center px-3">
        <button
          type="button"
          onClick={() => setDockOpen((v) => !v)}
          aria-expanded={dockOpen}
          className={`pointer-events-auto mb-1.5 inline-flex items-center gap-1 rounded-t-md border px-2.5 py-0.5 text-[11px] font-medium shadow-xs ${
            darkMode
              ? 'border-slate-700 bg-slate-900/95 text-slate-200 hover:bg-slate-800'
              : 'border-slate-200 bg-white/95 text-slate-600 hover:bg-slate-50'
          }`}
        >
          {dockOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
          {dockOpen ? 'Hide View Controls' : 'Show View Controls'}
        </button>

        {dockOpen && (
          <div
            className={`pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-xl border p-1 shadow-sm ${
              darkMode
                ? 'border-slate-700 bg-slate-900/95 text-slate-100'
                : 'border-slate-200 bg-white/96 text-slate-700'
            }`}
          >
            <button
              type="button"
              onClick={() => setPreset('isometric')}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                preset === 'isometric'
                  ? 'bg-red-600 text-white'
                  : darkMode
                    ? 'hover:bg-slate-800'
                    : 'hover:bg-slate-100'
              }`}
            >
              <Eye className="h-3.5 w-3.5" />
              3D Orbit
            </button>
            <button
              type="button"
              onClick={() => setPreset('top')}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                preset === 'top'
                  ? 'bg-red-600 text-white'
                  : darkMode
                    ? 'hover:bg-slate-800'
                    : 'hover:bg-slate-100'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Top Down
            </button>
            <button
              type="button"
              onClick={() => setPreset('follow')}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                preset === 'follow'
                  ? 'bg-red-600 text-white'
                  : darkMode
                    ? 'hover:bg-slate-800'
                    : 'hover:bg-slate-100'
              }`}
            >
              <Crosshair className="h-3.5 w-3.5" />
              Follow Rider
            </button>

            <span className={`mx-1 hidden h-4 w-px sm:inline-block ${darkMode ? 'bg-slate-700' : 'bg-slate-200'}`} />

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to daylight city theme' : 'Switch to dusk city theme'}
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                darkMode ? 'hover:bg-slate-800' : 'hover:bg-slate-100'
              }`}
            >
              {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              {darkMode ? 'Day' : 'Dusk'}
            </button>

            {onSwitchTo2D && (
              <button
                type="button"
                onClick={onSwitchTo2D}
                className={`whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  darkMode ? 'hover:bg-slate-800' : 'hover:bg-slate-100'
                }`}
              >
                2D Flat
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
