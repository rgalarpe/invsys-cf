export const PAGE_SIZE = 50;

// Shared "Showing a–b of n" + Previous/Next footer
export default function Pager({ page, total, pageSize = PAGE_SIZE, onPage }) {
  if (total <= 0) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  return (
    <div className="pager">
      <span className="muted num">Showing {from}–{to} of {total}</span>
      <div className="pager-btns">
        <button className="btn-secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <button className="btn-secondary" disabled={to >= total} onClick={() => onPage(page + 1)}>Next</button>
      </div>
    </div>
  );
}
