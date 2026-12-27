import { useEffect, useRef } from 'react';
import type { LatLng, Order, Restaurant, Rider } from '../types';
import { CITY_BOUNDS } from '../utils/api';

interface CityMapProps {
  restaurants: Restaurant[];
  riders: Rider[];
  orders: Order[];
  selectedOrderId: string | null;
  selectedRiderId: string | null;
  onSelectOrder: (orderId: string | null) => void;
  onSelectRider: (riderId: string | null) => void;
}

const NEIGHBORHOODS: Array<{ name: string; lat: number; lng: number }> = [
  { name: 'MG Road', lat: 12.9752, lng: 77.6005 },
  { name: 'Indiranagar', lat: 12.9825, lng: 77.6410 },
  { name: 'Ulsoor', lat: 12.9850, lng: 77.6255 },
  { name: 'Domlur', lat: 12.9635, lng: 77.6465 },
  { name: 'Koramangala', lat: 12.9288, lng: 77.6165 },
  { name: 'Richmond Town', lat: 12.9542, lng: 77.5960 },
  { name: 'HSR Layout', lat: 12.9095, lng: 77.6435 },
  { name: 'Bellandur', lat: 12.9260, lng: 77.6765 },
  { name: 'Jayanagar', lat: 12.9225, lng: 77.5920 },
  { name: 'CV Raman Nagar', lat: 12.9885, lng: 77.6615 },
];

const ARTERIALS: Array<Array<[number, number]>> = [
  // Inner Ring Road
  [
    [12.985, 77.630],
    [12.975, 77.640],
    [12.960, 77.640],
    [12.942, 77.630],
    [12.927, 77.625],
    [12.912, 77.642],
  ],
  // Old Airport Road
  [
    [12.970, 77.592],
    [12.964, 77.615],
    [12.959, 77.638],
    [12.957, 77.660],
    [12.956, 77.685],
  ],
  // Hosur Road / Silk Board corridor
  [
    [12.958, 77.599],
    [12.941, 77.612],
    [12.925, 77.622],
    [12.910, 77.628],
  ],
  // Outer Ring Road East
  [
    [12.912, 77.642],
    [12.920, 77.662],
    [12.931, 77.678],
    [12.955, 77.685],
    [12.985, 77.676],
  ],
  // MG Road -> Indiranagar 100ft
  [
    [12.975, 77.588],
    [12.975, 77.615],
    [12.978, 77.641],
    [12.982, 77.665],
  ],
];

export function CityMap({
  restaurants,
  riders,
  orders,
  selectedOrderId,
  selectedRiderId,
  onSelectOrder,
  onSelectRider,
}: CityMapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dataRef = useRef({ restaurants, riders, orders, selectedOrderId, selectedRiderId });
  const interpolatedRef = useRef<Map<string, { lat: number; lng: number; headingDeg: number }>>(
    new Map()
  );

  dataRef.current = { restaurants, riders, orders, selectedOrderId, selectedRiderId };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;

    const project = (loc: LatLng, w: number, h: number) => {
      const pad = 28;
      const x =
        pad +
        ((loc.lng - CITY_BOUNDS.minLng) / (CITY_BOUNDS.maxLng - CITY_BOUNDS.minLng)) *
          (w - pad * 2);
      const y =
        pad +
        ((CITY_BOUNDS.maxLat - loc.lat) / (CITY_BOUNDS.maxLat - CITY_BOUNDS.minLat)) *
          (h - pad * 2);
      return { x, y };
    };

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(300, rect.width);
      const h = Math.max(300, rect.height);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);

      // Subtle cartographic surface
      ctx.fillStyle = '#fafbfc';
      ctx.fillRect(0, 0, w, h);

      // Spatial grid cells (matching backend ~0.012 deg cells subtly)
      ctx.strokeStyle = '#eef1f5';
      ctx.lineWidth = 1;
      const cellDeg = 0.012;
      for (let lat = Math.ceil(CITY_BOUNDS.minLat / cellDeg) * cellDeg; lat <= CITY_BOUNDS.maxLat; lat += cellDeg) {
        const p1 = project({ lat, lng: CITY_BOUNDS.minLng }, w, h);
        const p2 = project({ lat, lng: CITY_BOUNDS.maxLng }, w, h);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }
      for (let lng = Math.ceil(CITY_BOUNDS.minLng / cellDeg) * cellDeg; lng <= CITY_BOUNDS.maxLng; lng += cellDeg) {
        const p1 = project({ lat: CITY_BOUNDS.minLat, lng }, w, h);
        const p2 = project({ lat: CITY_BOUNDS.maxLat, lng }, w, h);
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.stroke();
      }

      // Arterials
      ctx.strokeStyle = '#e2e7ee';
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const road of ARTERIALS) {
        ctx.beginPath();
        road.forEach(([lat, lng], idx) => {
          const p = project({ lat, lng }, w, h);
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();
      }

      // Neighborhood labels
      ctx.font = '500 11px "DM Sans", system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const n of NEIGHBORHOODS) {
        const p = project({ lat: n.lat, lng: n.lng }, w, h);
        ctx.fillText(n.name, p.x, p.y);
      }

      const {
        restaurants: rests,
        riders: curRiders,
        orders: curOrders,
        selectedOrderId: selOrdId,
        selectedRiderId: selRiderId,
      } = dataRef.current;

      // Interpolate rider coordinates smoothly between 5s server pings
      const riderPosMap = new Map<string, { lat: number; lng: number; headingDeg: number }>();
      for (const r of curRiders) {
        const prev = interpolatedRef.current.get(r.id);
        if (!prev) {
          const entry = { lat: r.location.lat, lng: r.location.lng, headingDeg: r.headingDeg };
          interpolatedRef.current.set(r.id, entry);
          riderPosMap.set(r.id, entry);
        } else {
          prev.lat += (r.location.lat - prev.lat) * 0.12;
          prev.lng += (r.location.lng - prev.lng) * 0.12;
          prev.headingDeg = r.headingDeg;
          riderPosMap.set(r.id, prev);
        }
      }

      // Active order route lines
      const activeOrders = curOrders.filter(
        (o) =>
          o.status === 'READY' ||
          o.status === 'DISPATCHING' ||
          o.status === 'ASSIGNED' ||
          o.status === 'PICKED_UP'
      );

      for (const ord of activeOrders) {
        const isSelected = ord.id === selOrdId;
        const pPickup = project(ord.pickupLocation, w, h);
        const pDrop = project(ord.dropoffLocation, w, h);
        const rPos = ord.assignedRiderId ? riderPosMap.get(ord.assignedRiderId) : undefined;
        const pRider = rPos ? project(rPos, w, h) : null;

        if (pRider && ord.status === 'ASSIGNED') {
          // Rider -> Restaurant (solid), Restaurant -> Customer (dashed)
          ctx.save();
          ctx.strokeStyle = isSelected ? '#dc2626' : '#94a3b8';
          ctx.lineWidth = isSelected ? 2.5 : 1.25;
          ctx.beginPath();
          ctx.moveTo(pRider.x, pRider.y);
          ctx.lineTo(pPickup.x, pPickup.y);
          ctx.stroke();

          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = isSelected ? '#f87171' : '#cbd5e1';
          ctx.beginPath();
          ctx.moveTo(pPickup.x, pPickup.y);
          ctx.lineTo(pDrop.x, pDrop.y);
          ctx.stroke();
          ctx.restore();
        } else if (pRider && ord.status === 'PICKED_UP') {
          ctx.save();
          ctx.strokeStyle = isSelected ? '#15803d' : '#86efac';
          ctx.lineWidth = isSelected ? 2.5 : 1.4;
          ctx.beginPath();
          ctx.moveTo(pRider.x, pRider.y);
          ctx.lineTo(pDrop.x, pDrop.y);
          ctx.stroke();
          ctx.restore();
        } else if (isSelected) {
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = '#dc2626';
          ctx.lineWidth = 1.75;
          ctx.beginPath();
          ctx.moveTo(pPickup.x, pPickup.y);
          ctx.lineTo(pDrop.x, pDrop.y);
          ctx.stroke();
          ctx.restore();
        }

        // Customer drop-off pin
        ctx.save();
        ctx.beginPath();
        ctx.arc(pDrop.x, pDrop.y, isSelected ? 6 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = isSelected ? '#dc2626' : '#64748b';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        if (isSelected) {
          ctx.font = '600 10px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          const dropLabel = `DROP · ${ord.id}`;
          ctx.lineWidth = 3.5;
          ctx.strokeStyle = 'rgba(250, 251, 252, 0.94)';
          ctx.lineJoin = 'round';
          ctx.strokeText(dropLabel, pDrop.x + 10, pDrop.y);
          ctx.fillStyle = '#0f172a';
          ctx.fillText(dropLabel, pDrop.x + 10, pDrop.y);
        }
        ctx.restore();
      }

      // Restaurants
      for (const rest of rests) {
        const p = project(rest.location, w, h);
        const hasSelectedOrder = activeOrders.some(
          (o) => o.id === selOrdId && o.restaurantId === rest.id
        );
        const size = hasSelectedOrder ? 10 : 7;
        ctx.save();
        ctx.fillStyle = hasSelectedOrder ? '#111827' : '#475569';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.fillRect(p.x - size / 2, p.y - size / 2, size, size);
        ctx.strokeRect(p.x - size / 2, p.y - size / 2, size, size);
        if (hasSelectedOrder) {
          ctx.font = '600 10px "DM Sans", sans-serif';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.lineWidth = 3.5;
          ctx.strokeStyle = 'rgba(250, 251, 252, 0.94)';
          ctx.lineJoin = 'round';
          ctx.strokeText(rest.name, p.x + 9, p.y - 10);
          ctx.fillStyle = '#111827';
          ctx.fillText(rest.name, p.x + 9, p.y - 10);
        }
        ctx.restore();
      }

      // Riders (directional chevron / dot)
      for (const r of curRiders) {
        const pos = riderPosMap.get(r.id) ?? r.location;
        const p = project(pos, w, h);
        const isSelected = r.id === selRiderId || (selOrdId !== null && r.activeOrderIds.includes(selOrdId));

        let color = '#16a34a'; // AVAILABLE
        if (r.status === 'OFFLINE' || r.isStale) color = '#94a3b8';
        else if (r.status === 'BUSY') color = '#d97706';
        else if (r.activeOrderIds.length > 0) color = '#2563eb'; // carrying, still has capacity

        ctx.save();
        ctx.translate(p.x, p.y);

        if (isSelected) {
          ctx.beginPath();
          ctx.arc(0, 0, 13, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(220, 38, 38, 0.14)';
          ctx.fill();
          ctx.strokeStyle = '#dc2626';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        const rad = ((r.headingDeg - 90) * Math.PI) / 180;
        ctx.rotate(rad);
        ctx.beginPath();
        ctx.moveTo(8, 0);
        ctx.lineTo(-6, -5.5);
        ctx.lineTo(-3.5, 0);
        ctx.lineTo(-6, 5.5);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.25;
        ctx.stroke();
        ctx.restore();

        // Compact ID label for selected rider or busy rider
        if (isSelected || r.activeOrderIds.length > 0) {
          ctx.save();
          ctx.font = '500 10px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          const label = `${r.id}${r.activeOrderIds.length > 0 ? ` (${r.activeOrderIds.length}/${r.capacity})` : ''}`;
          ctx.lineWidth = 3.5;
          ctx.strokeStyle = 'rgba(250, 251, 252, 0.94)';
          ctx.lineJoin = 'round';
          ctx.strokeText(label, p.x, p.y + 12);
          ctx.fillStyle = isSelected ? '#dc2626' : '#1e293b';
          ctx.fillText(label, p.x, p.y + 12);
          ctx.restore();
        }
      }

      ctx.restore();
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafId);
  }, []);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;
    const w = rect.width;
    const h = rect.height;
    const pad = 28;

    const project = (loc: LatLng) => ({
      x:
        pad +
        ((loc.lng - CITY_BOUNDS.minLng) / (CITY_BOUNDS.maxLng - CITY_BOUNDS.minLng)) *
          (w - pad * 2),
      y:
        pad +
        ((CITY_BOUNDS.maxLat - loc.lat) / (CITY_BOUNDS.maxLat - CITY_BOUNDS.minLat)) *
          (h - pad * 2),
    });

    // Check riders first
    let closestRider: { id: string; dist: number } | null = null;
    for (const r of riders) {
      const p = project(interpolatedRef.current.get(r.id) ?? r.location);
      const dist = Math.hypot(p.x - clickX, p.y - clickY);
      if (dist < 18 && (!closestRider || dist < closestRider.dist)) {
        closestRider = { id: r.id, dist };
      }
    }
    if (closestRider) {
      const r = riders.find((x) => x.id === closestRider!.id);
      onSelectRider(closestRider.id);
      if (r && r.activeOrderIds.length > 0) {
        onSelectOrder(r.activeOrderIds[0]);
      }
      return;
    }

    // Check active drop-off pins
    for (const o of orders) {
      if (o.status === 'DELIVERED' || o.status === 'CANCELLED') continue;
      const p = project(o.dropoffLocation);
      if (Math.hypot(p.x - clickX, p.y - clickY) < 16) {
        onSelectOrder(o.id);
        onSelectRider(o.assignedRiderId);
        return;
      }
    }

    onSelectOrder(null);
    onSelectRider(null);
  };

  return (
    <div className="relative h-full min-h-[420px] w-full overflow-hidden rounded-b-xl bg-[#fafbfc]">
      <canvas
        ref={canvasRef}
        data-testid="city-dispatch-canvas"
        onClick={handleClick}
        className="block h-full w-full cursor-pointer"
        aria-label="Live city order dispatch map"
      />

      {/* Minimal unobtrusive legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-slate-200/90 bg-white/95 px-3 py-1.5 text-[11px] text-slate-600 shadow-xs">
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
          At capacity
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-slate-400" />
          Offline / stale
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 bg-slate-700" />
          Restaurant
        </span>
      </div>
    </div>
  );
}
