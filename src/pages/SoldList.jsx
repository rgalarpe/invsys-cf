import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { api } from '../api.js';
import Pager from '../components/Pager.jsx';
import { money, shortDateTime } from '../format.js';

export default function SoldList() {
  const [order, setOrder] = useState('desc'); // newest first by default
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    api(`/admin/dashboard/sold?order=${order}&page=${page}`)
      .then((d) => { if (live) { setData(d); setError(''); } })
      .catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [order, page]);

  const rows = data?.rows || [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1 className="page-title">Sold items</h1>
          <p className="muted">
            <Link className="row-link" to="/admin">← Dashboard</Link>
            {data && ` · ${data.total} transaction${data.total === 1 ? '' : 's'}`}
          </p>
        </div>
      </div>

      {error && <div className="alert-danger" role="alert">{error}</div>}

      <div className="card flush">
        {!data && !error ? (
          <div className="empty">Loading…</div>
        ) : rows.length === 0 ? (
          <div className="empty">No sales yet.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>
                    <button
                      className="btn-secondary btn-sm"
                      onClick={() => { setOrder(order === 'desc' ? 'asc' : 'desc'); setPage(1); }}
                      aria-label={`Date, sorted ${order === 'desc' ? 'newest' : 'oldest'} first. Click to reverse.`}
                    >
                      Date {order === 'desc' ? <ArrowDown size={14} /> : <ArrowUp size={14} />}
                    </button>
                  </th>
                  <th>Item</th>
                  <th>Qty</th>
                  <th>Unit price</th>
                  <th>Total</th>
                  <th>Sold by</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="muted">{shortDateTime(r.created_at)}</td>
                    <td>
                      <div className="cell-title">
                        <Link className="row-link" to={`/inventory/${r.product_id}`}>{r.product_name}</Link>
                      </div>
                    </td>
                    <td>{r.quantity.toLocaleString()}</td>
                    <td className="muted">{money(r.unit_price_cents)}</td>
                    <td>{money(r.total_cents)}</td>
                    <td className="muted">{r.by_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && <Pager page={page} total={data.total} onPage={setPage} />}
      </div>
    </>
  );
}
