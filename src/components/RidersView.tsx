import { useState, type FormEvent } from 'react';
import { MapPin, Plus } from 'lucide-react';
import type { Rider, RiderStatus } from '../types';
import { api, formatAge, RIDER_STATUS_TEXT_CLASS } from '../utils/api';

interface RidersViewProps {
  riders: Rider[];
  onRefresh: () => void;
}

export function RidersView({ riders, onRefresh }: RidersViewProps) {
  const [statusFilter, setStatusFilter] = useState<'ALL' | RiderStatus>('ALL');
  const [selectedRiderId, setSelectedRiderId] = useState<string>(riders[0]?.id ?? 'RD-101');
  const [pingLat, setPingLat] = useState('12.9712');
  const [pingLng, setPingLng] = useState('77.6380');
  const [pingSpeed, setPingSpeed] = useState('28');
  const [pingFeedback, setPingFeedback] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newVehicle, setNewVehicle] = useState<'BIKE' | 'SCOOTER' | 'EBIKE'>('SCOOTER');
  const [newCap, setNewCap] = useState('2');
  const [newWeight, setNewWeight] = useState('8');
  const [addFeedback, setAddFeedback] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const filtered = riders.filter((r) => (statusFilter === 'ALL' ? true : r.status === statusFilter));

  const handleToggleStatus = async (rider: Rider) => {
    setPingFeedback(null);
    try {
      const next = rider.status === 'OFFLINE' ? 'AVAILABLE' : 'OFFLINE';
      await api.setRiderStatus(rider.id, next);
      onRefresh();
    } catch (err) {
      setPingFeedback(err instanceof Error ? err.message : 'Unable to update rider status');
    }
  };

  const handleSendPing = async (e: FormEvent) => {
    e.preventDefault();
    setPingFeedback(null);
    setBusy(true);
    try {
      const res = await api.sendRiderPing(selectedRiderId, {
        lat: Number(pingLat),
        lng: Number(pingLng),
        speedKmh: Number(pingSpeed),
      });
      setPingFeedback(
        res.accepted
          ? `Ping accepted for ${selectedRiderId} (seq #${res.rider.lastSeq}). ETAs recalculated.`
          : `Ping rejected: ${res.reason}`
      );
      onRefresh();
    } catch (err) {
      setPingFeedback(err instanceof Error ? err.message : 'Ping failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAddRider = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setAddFeedback(null);
    try {
      const res = await api.createRider({
        name: newName.trim(),
        vehicle: newVehicle,
        capacity: Number(newCap),
        maxLoadWeightKg: Number(newWeight),
        location: { lat: 12.956, lng: 77.628 },
      });
      setNewName('');
      setAddFeedback(`Registered ${res.rider.name} (${res.rider.id}).`);
      onRefresh();
    } catch (err) {
      setAddFeedback(err instanceof Error ? err.message : 'Could not register rider');
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white xl:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(['ALL', 'AVAILABLE', 'BUSY', 'OFFLINE'] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setStatusFilter(s)}
                className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  statusFilter === s
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {s === 'ALL' ? 'All' : s.charAt(0) + s.slice(1).toLowerCase()}
              </button>
            ))}
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-500">
            {filtered.length} riders
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Rider</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 text-right font-medium">Load</th>
                <th className="px-4 py-2.5 text-right font-medium">Weight</th>
                <th className="px-4 py-2.5 text-right font-medium">Speed</th>
                <th className="px-4 py-2.5 text-right font-medium">Last Ping</th>
                <th className="px-4 py-2.5 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((r) => (
                <tr key={r.id} className="transition-colors hover:bg-slate-50">
                  <td className="whitespace-nowrap px-4 py-2.5">
                    <div className="font-medium text-slate-900">{r.name}</div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {r.id} · {r.vehicle.toLowerCase()}
                    </div>
                  </td>
                  <td className={`whitespace-nowrap px-4 py-2.5 ${RIDER_STATUS_TEXT_CLASS[r.status]}`}>
                    {r.status}
                    {r.isStale ? ' (stale)' : ''}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                    {r.activeOrderIds.length}/{r.capacity}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">
                    {r.currentLoadWeightKg.toFixed(1)}/{r.maxLoadWeightKg} kg
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums text-slate-600">
                    {r.speedKmh} km/h
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums text-slate-500">
                    {formatAge(r.lastPingAt)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => handleToggleStatus(r)}
                      className="font-medium text-slate-700 hover:text-red-600 hover:underline"
                    >
                      {r.status === 'OFFLINE' ? 'Set Online' : 'Set Offline'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="space-y-5 xl:col-span-4">
        {/* Manual GPS Ping Tester */}
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <MapPin className="h-4 w-4 text-red-600" />
            Send GPS Ping
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Calls <span className="font-mono">POST /api/riders/:id/location</span> and recalculates ETAs.
          </p>

          <form onSubmit={handleSendPing} className="mt-4 space-y-3">
            <div>
              <label htmlFor="ping-rider" className="mb-1 block text-xs font-medium text-slate-700">
                Rider
              </label>
              <select
                id="ping-rider"
                value={selectedRiderId}
                onChange={(e) => setSelectedRiderId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-red-600 focus:outline-none"
              >
                {riders.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id} — {r.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label htmlFor="ping-lat" className="mb-1 block text-xs font-medium text-slate-700">
                  Lat
                </label>
                <input
                  id="ping-lat"
                  type="number"
                  step="0.0001"
                  value={pingLat}
                  onChange={(e) => setPingLat(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs tabular-nums focus:border-red-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="ping-lng" className="mb-1 block text-xs font-medium text-slate-700">
                  Lng
                </label>
                <input
                  id="ping-lng"
                  type="number"
                  step="0.0001"
                  value={pingLng}
                  onChange={(e) => setPingLng(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs tabular-nums focus:border-red-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="ping-speed" className="mb-1 block text-xs font-medium text-slate-700">
                  km/h
                </label>
                <input
                  id="ping-speed"
                  type="number"
                  value={pingSpeed}
                  onChange={(e) => setPingSpeed(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs tabular-nums focus:border-red-600 focus:outline-none"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
            >
              Ingest Location Ping
            </button>
            {pingFeedback && <p className="text-xs text-slate-600">{pingFeedback}</p>}
          </form>
        </section>

        {/* Register Rider */}
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Plus className="h-4 w-4 text-slate-600" />
            Register Rider
          </h2>
          <form onSubmit={handleAddRider} className="mt-3 space-y-3">
            <input
              type="text"
              placeholder="Full name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              aria-label="Rider name"
              required
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-red-600 focus:outline-none"
            />
            <div className="grid grid-cols-3 gap-2">
              <select
                value={newVehicle}
                onChange={(e) => setNewVehicle(e.target.value as 'BIKE' | 'SCOOTER' | 'EBIKE')}
                aria-label="Vehicle type"
                className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs focus:border-red-600 focus:outline-none"
              >
                <option value="SCOOTER">Scooter</option>
                <option value="BIKE">Bike</option>
                <option value="EBIKE">E-Bike</option>
              </select>
              <input
                type="number"
                min="1"
                max="10"
                value={newCap}
                onChange={(e) => setNewCap(e.target.value)}
                aria-label="Max orders capacity"
                title="Max orders"
                className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono text-xs tabular-nums focus:border-red-600 focus:outline-none"
              />
              <input
                type="number"
                min="1"
                max="50"
                value={newWeight}
                onChange={(e) => setNewWeight(e.target.value)}
                aria-label="Max weight kg"
                title="Max weight kg"
                className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono text-xs tabular-nums focus:border-red-600 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50"
            >
              Add to Fleet
            </button>
            {addFeedback && <p className="text-xs text-slate-600">{addFeedback}</p>}
          </form>
        </section>
      </div>
    </div>
  );
}
