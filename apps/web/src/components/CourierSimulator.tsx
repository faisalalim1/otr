import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api.js';
import { SHIPMENT_LABEL } from '../lib/format.js';
import { Code, ErrorNote } from './ui.js';

const OUTBOUND = ['PICKED_UP', 'IN_TRANSIT', 'DELAYED', 'OUT_FOR_DELIVERY', 'FAILED_ATTEMPT', 'DELIVERED'];
const RETURN_LEG = ['PICKED_UP', 'FAILED_ATTEMPT', 'IN_TRANSIT', 'DELIVERED'];

/**
 * Plays the courier: sends a tracking event for a simulator shipment.
 * Events go through the real webhook pipeline, so the change shows a few seconds later.
 */
export function CourierSimulator({ awb, direction }: { awb: string; direction: 'OUTBOUND' | 'RETURN' }) {
  const qc = useQueryClient();
  const [sent, setSent] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: (status: string) =>
      api<{ duplicate: boolean }>('/admin/simulator/courier-events', {
        method: 'POST',
        body: { awb, status, description: direction === 'RETURN' && status === 'FAILED_ATTEMPT' ? 'Customer not available' : SHIPMENT_LABEL[status] },
      }),
    onSuccess: (_r, status) => {
      setSent(status);
      // The worker applies it within a couple of seconds.
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['admin'] }), 2500);
    },
  });
  return (
    <div className="sim">
      <p className="small">
        Courier simulator for <Code>{awb}</Code>
        {sent && <span className="muted"> · sent "{SHIPMENT_LABEL[sent]}", updating…</span>}
      </p>
      <div className="sim-buttons">
        {(direction === 'OUTBOUND' ? OUTBOUND : RETURN_LEG).map((s) => (
          <button key={s} type="button" className="btn btn-secondary btn-sm" disabled={m.isPending} onClick={() => m.mutate(s)}>
            {direction === 'RETURN' && s === 'DELIVERED' ? 'Reached warehouse' : direction === 'RETURN' && s === 'FAILED_ATTEMPT' ? 'Pickup failed' : SHIPMENT_LABEL[s]}
          </button>
        ))}
      </div>
      <ErrorNote error={m.error} />
    </div>
  );
}
