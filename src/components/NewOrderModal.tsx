import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { Restaurant } from '../types';
import { api } from '../utils/api';

interface NewOrderModalProps {
  open: boolean;
  restaurants: Restaurant[];
  onClose: () => void;
  onCreated: (orderId: string) => void;
}

const DROPOFF_PRESETS = [
  { label: 'Indiranagar 100ft Rd', lat: 12.9718, lng: 77.6412 },
  { label: 'Koramangala 4th Block', lat: 12.9369, lng: 77.6285 },
  { label: 'MG Road Central', lat: 12.9742, lng: 77.6062 },
  { label: 'HSR Sector 2', lat: 12.9148, lng: 77.6382 },
  { label: 'Domlur Inner Ring', lat: 12.9615, lng: 77.6455 },
  { label: 'Bellandur Lakeview', lat: 12.9312, lng: 77.6710 },
];

export function NewOrderModal({ open, restaurants, onClose, onCreated }: NewOrderModalProps) {
  const [restaurantId, setRestaurantId] = useState(restaurants[0]?.id ?? 'rest-01');
  const [customerName, setCustomerName] = useState('Rohan Verma');
  const [itemsSummary, setItemsSummary] = useState('2× Dum Biryani & Garlic Naan');
  const [weightKg, setWeightKg] = useState('1.4');
  const [presetIdx, setPresetIdx] = useState(0);
  const [autoReady, setAutoReady] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const selectedRestaurantId = restaurants.some((r) => r.id === restaurantId)
    ? restaurantId
    : restaurants[0]?.id ?? 'rest-01';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsedWeight = Number(weightKg);
    if (!customerName.trim() || !itemsSummary.trim()) {
      setError('Customer name and items summary are required.');
      return;
    }
    if (!Number.isFinite(parsedWeight) || parsedWeight <= 0 || parsedWeight > 25) {
      setError('Order weight must be between 0.1 and 25 kg.');
      return;
    }

    const dropoff = DROPOFF_PRESETS[presetIdx] ?? DROPOFF_PRESETS[0];
    setSubmitting(true);
    try {
      const res = await api.createOrder({
        restaurantId: selectedRestaurantId,
        customerName: customerName.trim(),
        itemsSummary: itemsSummary.trim(),
        weightKg: parsedWeight,
        dropoffLocation: { lat: dropoff.lat, lng: dropoff.lng },
        autoReady,
      });
      onCreated(res.order.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to place order');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-order-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-lg">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 id="new-order-title" className="text-base font-semibold text-slate-900">
            Create Order
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <div>
            <label htmlFor="order-restaurant" className="mb-1 block text-xs font-medium text-slate-700">
              Restaurant
            </label>
            <select
              id="order-restaurant"
              value={selectedRestaurantId}
              onChange={(e) => setRestaurantId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
            >
              {restaurants.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} — {r.neighborhood}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="order-customer" className="mb-1 block text-xs font-medium text-slate-700">
                Customer Name
              </label>
              <input
                id="order-customer"
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="order-weight" className="mb-1 block text-xs font-medium text-slate-700">
                Package Weight (kg)
              </label>
              <input
                id="order-weight"
                type="number"
                step="0.1"
                min="0.1"
                max="25"
                value={weightKg}
                onChange={(e) => setWeightKg(e.target.value)}
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-red-600 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="order-items" className="mb-1 block text-xs font-medium text-slate-700">
              Items Summary
            </label>
            <input
              id="order-items"
              type="text"
              value={itemsSummary}
              onChange={(e) => setItemsSummary(e.target.value)}
              required
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="order-dropoff" className="mb-1 block text-xs font-medium text-slate-700">
              Customer Drop-off Zone
            </label>
            <select
              id="order-dropoff"
              value={presetIdx}
              onChange={(e) => setPresetIdx(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
            >
              {DROPOFF_PRESETS.map((p, idx) => (
                <option key={p.label} value={idx}>
                  {p.label} ({p.lat.toFixed(4)}, {p.lng.toFixed(4)})
                </option>
              ))}
            </select>
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={autoReady}
              onChange={(e) => setAutoReady(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 accent-red-600"
            />
            <span>Mark food ready immediately (enqueue async dispatch)</span>
          </label>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-red-700 disabled:opacity-50"
            >
              {submitting ? 'Submitting...' : autoReady ? 'Create & Enqueue' : 'Place Order'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
