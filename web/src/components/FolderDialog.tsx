import { useEffect, useRef, useState } from 'react';
import { apiFetch, folderPath, type FolderItem, type FileItem } from '../api';

type Props = {
  files: FileItem[] | null;
  folders: FolderItem[];
  parentId: number | null;
  onClose: () => void;
  onCreated: (folder: FolderItem) => void;
  onMoved: (ids: number[], destination: number | null, failed: number[]) => void;
};

export function FolderDialog({ files, folders, parentId, onClose, onCreated, onMoved }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [destination, setDestination] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const parent = folders.find(f => f.id === parentId);
  const destinationId = Number(destination) || null;
  const pending = files?.filter(f => f.folder_id !== destinationId) ?? [];
  useEffect(() => { ref.current?.showModal(); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (!files) {
        const result = await apiFetch<{ folder: FolderItem }>('/api/folders', {
          method: 'POST', body: JSON.stringify({ name: name.trim(), parent_id: parentId }),
        });
        onCreated(result.folder);
      } else {
        const moved: number[] = [];
        const failed: number[] = [];
        for (const file of pending) {
          try {
            await apiFetch('/api/files/' + file.id, {
              method: 'PATCH', body: JSON.stringify({ folder_id: destinationId ?? 0 }),
            });
            moved.push(file.id);
          } catch { failed.push(file.id); }
        }
        onMoved(moved, destinationId, failed);
      }
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  return <dialog ref={ref} className="folder-dialog panel" aria-labelledby="folder-title"
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit} className="form-grid">
      <h2 id="folder-title">{files ? `ย้าย ${files.length} ไฟล์ไปยัง…` : 'สร้างโฟลเดอร์'}</h2>
      {files ? <label>โฟลเดอร์ปลายทาง
        <select className="select" required disabled={busy} value={destination} onChange={e => setDestination(e.target.value)}>
          <option value="" disabled>เลือกปลายทาง</option>
          <option value="0">ไดรฟ์ของฉัน (ระดับบนสุด)</option>
          {folders.map(f => <option key={f.id} value={f.id}>{folderPath(f, folders)}</option>)}
        </select>
      </label> : <>
        <small>ตำแหน่ง · {parent ? folderPath(parent, folders) : 'ไดรฟ์ของฉัน'}</small>
        <label>ชื่อโฟลเดอร์<input className="input" autoFocus required disabled={busy} value={name} onChange={e => setName(e.target.value)} /></label>
      </>}
      {error && <div role="alert">{error}</div>}
      <div className="folder-controls">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>ยกเลิก</button>
        <button className="btn btn-sky" disabled={busy || (files ? !destination || !pending.length : !name.trim())}>
          {busy ? 'กำลังบันทึก…' : files ? 'ย้ายมาที่นี่' : 'สร้าง'}
        </button>
      </div>
    </form>
  </dialog>;
}
