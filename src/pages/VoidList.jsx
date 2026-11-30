import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { api } from '../api.js';
import { shortDateTime } from '../format.js';
import Pager from '../components/Pager.jsx';
import DenyModal from '../components/DenyModal.jsx';

const FILTERS = [
  { k: 'all', label: 'All' },
  { k: 'pending', label: 'Pending' },
  { k: 'approved', label: 'Approved' },
];

export default function VoidList() {
  const [status, setStatus] = useState('all');
  const [order, setOrder] = useState('asc'); // oldest first by default
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [denying, setDenying] = useState(null);

  const load = useCallback(async () => {
    try {
      setData(await api(`/admin/dashboard/voids?status=${status}&order=${order}&page=${page}`));
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, [status, order, page]);

  useEffect(() => { load(); }, [load]);

  async function approve(v) {
    setActionError('');
    setBusyId(v.id);
    try {
      await api(`/void-requests/${v.id}/approve`, { method: 'POST' });
    } catch (e) {
      setActionError(e.message);
    }
    await load();
    setBusyId(null);
  }

  async function confirmDeny(reason) {
    await api(`/void-requests/${denying.id}/deny`, { method: 'POST', body: { reason } });
    await load();
  }

  const rows = data?.rows || [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Void entries</h1>
          <p className="muted">
            <Link className="row-link" to="/admin">← Dashboard</Link>
            {data && ` · ${data.total} entr${data.total === 1 ? 'y' : 'ies'}`}
          </p>
        </div>
        <div className="pills" role="group" aria-label="Filter by status">
          {FILTERS.map((f) => (
            <button
              key={f.k}
              className={`pill ${status === f.k ? 'active' : ''}`}
              aria-pressed={status === f.k}
              onClick={() => { setStatus(f.k); setPage(1); }}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="alert-danger" role="alert">{error}</div>}
      {actionError && <div className="alert-danger" role="alert">{actionError}</div>}

      <div className="card flush">
        {!data && !error ? (
          <div className="empty">Loading…</div>
        ) : rows.length === 0 ? (
          <div className="empty">No void entries{status === 'all' ? '' : ` that are ${status}`}.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Item</th>
                  <th>Details</th>
                  <th>
                    <button
                      className="btn-secondary btn-sm"
                      onClick={() => { setOrder(order === 'asc' ? 'desc' : 'asc'); setPage(1); }}
                      aria-label={`Requested, sorted ${order === 'asc' ? 'oldest' : 'newest'} first. Click to reverse.`}
                    >
                      Requested {order === 'asc' ? <ArrowUp size={14} /> : <ArrowDown size={14} />}
                    </button>
                  </th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rows.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <span className={`chip ${v.status === 'pending' ? 'chip-warning' : 'chip-success'}`}>
                        {v.status === 'pending' ? 'Pending' : 'Approved'}
                      </span>
                    </td>
                    <td>
                      <div className="cell-title">
                        <Link className="row-link" to={`/inventory/${v.product_id}`}>{v.product_name}</Link>
                      </div>
                    </td>
                    <td className="muted">
                      {v.quantity.toLocaleString()} unit{v.quantity === 1 ? '' : 's'} ·{' '}
                      {v.reason === 'damage' ? 'Damage' : 'Return'} · {v.by_name}
                      {v.note ? ` · ${v.note}` : ''}
                    </td>
                    <td className="muted">{shortDateTime(v.requested_at)}</td>
                    <td>
                      {v.status === 'pending' && (
                        <div className="row-actions">
                          <button
                            className="btn-secondary btn-sm"
                            disabled={busyId === v.id}
                            aria-label={`Approve void of ${v.quantity} units of ${v.product_name}`}
                            onClick={() => approve(v)}
                          >
                            Approve
                          </button>
                          <button
                            className="btn-secondary btn-sm danger"
                            disabled={busyId === v.id}
                            aria-label={`Deny void of ${v.quantity} units of ${v.product_name}`}
                            onClick={() => { setActionError(''); setDenying(v); }}
                          >
                            Deny
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && <Pager page={page} total={data.total} onPage={setPage} />}
      </div>

      <DenyModal request={denying} onClose={() => setDenying(null)} onConfirm={confirmDeny} />
    </>
  );
}
