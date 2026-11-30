import { useCallback, useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import { api } from '../api.js';

export default function RunMockActivity({ onDone }) {
  const [info, setInfo] = useState(null); // { limit, used, remaining, resets_at }
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { ok, text }

  const loadInfo = useCallback(async () => {
    try {
      setInfo(await api('/admin/maintenance/simulate'));
    } catch {
      /* the button simply stays enabled; the server enforces the limit anyway */
    }
  }, []);

  useEffect(() => { loadInfo(); }, [loadInfo]);

  async function run() {
    const confirmed = window.confirm(
      'Insert one day of mock activity?\n\nThis adds a few sales, and sometimes a restock or a void request, to the real data.'
    );
    if (!confirmed) return;

    setBusy(true);
    setResult(null);
    try {
      const d = await api('/admin/maintenance/simulate', { method: 'POST' });
      setInfo({ limit: d.limit, used: d.used, remaining: d.remaining, resets_at: d.resets_at });
      const r = d.run;
      if (r.note) {
        setResult({ ok: false, text: 'Nothing to insert: there are no products or no admin user.' });
      } else {
        const parts = [`${r.sold_events} sales (${r.sold_units} units)`];
        if (r.restocks) parts.push(`${r.restocks} restock${r.restocks === 1 ? '' : 's'}`);
        if (r.void_created) parts.push(`${r.void_created} void request`);
        if (r.large_orders) parts.push(`${r.large_orders} large order${r.large_orders === 1 ? '' : 's'}`);
        const resolved = r.void_approved + r.void_denied;
        if (resolved) parts.push(`${resolved} old void request${resolved === 1 ? '' : 's'} resolved`);
        setResult({ ok: true, text: `Added ${parts.join(', ')}.` });
      }
      await onDone?.();
    } catch (e) {
      setResult({ ok: false, text: e.message });
      await loadInfo();
    } finally {
      setBusy(false);
    }
  }

  const left = info ? info.remaining : null;
  const resetsAt = info
    ? new Date(info.resets_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : '';

  return (
    <div className="mock-actions">
      <div className="mock-row">
        {info && (
          <span className="mock-left">
            {left > 0
              ? `${left} of ${info.limit} runs left today`
              : `Daily limit reached. Resets at ${resetsAt}.`}
          </span>
        )}
        <button type="button" className="btn-secondary run-mock" onClick={run} disabled={busy || left === 0}>
          <Play size={14} strokeWidth={1.75} /> {busy ? 'Running…' : 'Run mock activity'}
        </button>
      </div>
      {result && (
        <div className={`mock-result ${result.ok ? 'ok' : 'err'}`} role="status" aria-live="polite">
          {result.text}
        </div>
      )}
    </div>
  );
}