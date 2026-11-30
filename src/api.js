export async function api(path, { method = 'GET', body } = {}) {
  const isBlob = typeof Blob !== 'undefined' && body instanceof Blob;
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': isBlob ? body.type : 'application/json' } : undefined,
    body: body ? (isBlob ? body : JSON.stringify(body)) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error || 'Something went wrong');
    err.status = res.status;
    throw err;
  }
  return data;
}