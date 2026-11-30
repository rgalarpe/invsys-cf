import { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { api } from '../api.js';
import { processImage } from '../image.js';

const PRICE_RE = /^\d{1,7}(\.\d{1,2})?$/;

export default function ItemFormModal({
  open, mode, item, categories, onClose, onSaved, onCategoryCreated,
}) {
  const ref = useRef(null);
  const nameRef = useRef(null);
  const fileRef = useRef(null);
  const isEdit = mode === 'edit';

  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [newCategory, setNewCategory] = useState('');
  const [price, setPrice] = useState('');
  const [qty, setQty] = useState('0');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  // Image state: imgBlob is the prepared (cropped + compressed) upload
  const [imgBlob, setImgBlob] = useState(null);
  const [imgPreview, setImgPreview] = useState('');
  const [removeImg, setRemoveImg] = useState(false);
  const [imgBusy, setImgBusy] = useState(false);
  const [imgError, setImgError] = useState('');

  useEffect(() => {
    if (!imgBlob) { setImgPreview(''); return undefined; }
    const url = URL.createObjectURL(imgBlob);
    setImgPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [imgBlob]);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setName(isEdit ? item.name : '');
      setCategoryId(isEdit ? String(item.category_id) : '');
      setNewCategory('');
      setPrice(isEdit ? (item.unit_price_cents / 100).toFixed(2) : '');
      setQty('0');
      setError('');
      setNotice('');
      setImgBlob(null);
      setRemoveImg(false);
      setImgError('');
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const existingUrl =
    isEdit && item?.image_v && !removeImg ? `/api/products/${item.id}/image?v=${item.image_v}` : '';
  const shown = imgPreview || existingUrl;

  async function onPick(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImgError('');
    setImgBusy(true);
    try {
      setImgBlob(await processImage(file));
      setRemoveImg(false);
    } catch (err) {
      setImgError(err.message);
    } finally {
      setImgBusy(false);
    }
  }

  function onRemoveImage() {
    if (imgBlob) setImgBlob(null); // discard the new pick (an existing image shows again)
    else setRemoveImg(true); // mark the saved image for removal
  }

  async function submit(e) {
    e.preventDefault();
    setError('');
    setNotice('');

    const trimmed = name.trim();
    if (!trimmed) return setError('Name is required');
    if (!PRICE_RE.test(price.trim())) return setError('Enter a valid price, e.g. 15.00');
    if (categoryId === '') return setError('Choose a category');
    if (categoryId === 'new' && !newCategory.trim()) return setError('Enter a category name');
    const initial = Number(qty);
    if (!isEdit && (!Number.isInteger(initial) || initial < 0)) {
      return setError('Initial quantity must be a whole number, 0 or more');
    }
    const cents = Math.round(parseFloat(price) * 100);

    setBusy(true);
    try {
      let cid = categoryId;
      if (cid === 'new') {
        const d = await api('/categories', { method: 'POST', body: { name: newCategory.trim() } });
        onCategoryCreated(d.item);
        cid = String(d.item.id);
        setCategoryId(cid); // so a retry after a later failure doesn't create it twice
        setNewCategory('');
      }

      // 1) Save the item details (skipped in edit mode if nothing changed)
      let saved;
      if (isEdit) {
        saved = item;
        const changed =
          trimmed !== item.name || Number(cid) !== item.category_id || cents !== item.unit_price_cents;
        if (changed) {
          const d = await api(`/products/${item.id}`, {
            method: 'PATCH',
            body: { name: trimmed, category_id: Number(cid), unit_price_cents: cents },
          });
          saved = d.item;
        }
      } else {
        const d = await api('/products', {
          method: 'POST',
          body: { name: trimmed, category_id: Number(cid), unit_price_cents: cents, quantity: initial },
        });
        saved = d.item;
      }

      // 2) Then the image, as its own request. A failure here never loses the details above.
      let imageProblem = '';
      if (imgBlob) {
        try {
          const r = await api(`/products/${saved.id}/image`, { method: 'PUT', body: imgBlob });
          saved = r.item;
        } catch (err) {
          imageProblem = err.message;
        }
      } else if (isEdit && removeImg && item.image_v) {
        try {
          const r = await api(`/products/${saved.id}/image`, { method: 'DELETE' });
          saved = r.item;
        } catch (err) {
          imageProblem = err.message;
        }
      }

      if (isEdit) {
        if (saved !== item) onSaved(saved);
        if (imageProblem) {
          setError(`Details saved, but the image failed: ${imageProblem}`);
        } else {
          ref.current?.close();
        }
      } else {
        // Stay open so several items can be added in a row
        onSaved(saved);
        setNotice(
          imageProblem
            ? `Added ${saved.name}, but the image failed: ${imageProblem}. Add it later from Edit item.`
            : `Added ${saved.name}.`
        );
        setName('');
        setPrice('');
        setQty('0');
        setImgBlob(null);
        setImgError('');
        nameRef.current?.focus();
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={ref}
      className="modal"
      onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) ref.current.close(); }}
    >
      <form className="modal-body" onSubmit={submit}>
        <h2 className="section-title">{isEdit ? 'Edit item' : 'Add item'}</h2>

        <label className="field">
          <span>Name</span>
          <input
            ref={nameRef}
            className="input"
            maxLength={100}
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        <label className="field">
          <span>Category</span>
          <select className="input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">Select…</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
            <option value="new">+ New category…</option>
          </select>
        </label>

        {categoryId === 'new' && (
          <label className="field">
            <span>New category name</span>
            <input className="input" maxLength={50} value={newCategory} onChange={(e) => setNewCategory(e.target.value)} />
          </label>
        )}

        <div className="field-row">
          <label className="field">
            <span>Unit price</span>
            <input
              className="input num"
              inputMode="decimal"
              placeholder="0.00"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          </label>
          {!isEdit && (
            <label className="field">
              <span>Initial quantity</span>
              <input
                className="input num"
                type="number"
                min="0"
                step="1"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
              />
            </label>
          )}
        </div>

        <div className="field">
          <span>Image (optional)</span>
          <div className="img-field">
            <div className="img-preview">
              {shown ? (
                <img src={shown} alt="" />
              ) : (
                <ImageIcon size={28} strokeWidth={1.25} aria-hidden="true" />
              )}
            </div>
            <div className="img-actions">
              <input ref={fileRef} type="file" accept="image/*" hidden onChange={onPick} />
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={imgBusy}
                onClick={() => fileRef.current?.click()}
              >
                {imgBusy ? 'Preparing…' : shown ? 'Replace image' : 'Choose image'}
              </button>
              {shown && (
                <button type="button" className="btn-secondary btn-sm" disabled={imgBusy} onClick={onRemoveImage}>
                  Remove
                </button>
              )}
              <span className="img-hint">Cropped to a square and compressed automatically.</span>
            </div>
          </div>
          {imgError && <div className="alert-danger" role="alert">{imgError}</div>}
        </div>

        {notice && <div className="alert-success" role="status">{notice}</div>}
        {error && <div className="alert-danger" role="alert">{error}</div>}

        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={() => ref.current.close()}>
            {isEdit ? 'Cancel' : 'Close'}
          </button>
          <button className="btn-primary" type="submit" disabled={busy || imgBusy}>
            {busy ? 'Saving…' : isEdit ? 'Save changes' : 'Add item'}
          </button>
        </div>
      </form>
    </dialog>
  );
}