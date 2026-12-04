import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import { apiFetch, exportZipUrl, formatBytes } from '../api';

interface Props {
  onClose: () => void;
}

export function ExportModal({ onClose }: Props) {
  const [scope, setScope] = useState<'all' | 'photo' | 'video' | 'file'>('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [preview, setPreview] = useState<{ count: number; total_bytes: number } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const qs = new URLSearchParams({ scope });
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    apiFetch<{ count: number; total_bytes: number }>(`/api/export/preview?${qs.toString()}`)
      .then((res) => {
        if (active) setPreview(res);
      })
      .catch(() => {
        if (active) setPreview(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [scope, from, to]);

  const handleDownload = () => {
    const url = exportZipUrl({ scope, from: from || undefined, to: to || undefined });
    window.open(url, '_blank');
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <h2 className="panel-title">ดาวน์โหลดข้อมูลลงเครื่อง (.zip)</h2>
          <button className="btn btn-sm" onClick={onClose}>
            <X size={14} />
          </button>
        </div>

        <div className="panel-body form-grid">
          <div className="field">
            <label>ประเภทข้อมูล</label>
            <div className="segmented" style={{ width: '100%', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)' }}>
              {[
                { id: 'all', label: 'ทั้งหมด' },
                { id: 'photo', label: 'รูปภาพ' },
                { id: 'video', label: 'วิดีโอ' },
                { id: 'file', label: 'ไฟล์' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  style={{ justifyContent: 'center' }}
                  className={scope === opt.id ? 'active' : ''}
                  onClick={() => setScope(opt.id as typeof scope)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label>ช่วงวันที่สร้างไฟล์จริง (เว้นว่างเพื่อเลือกทุกวัน)</label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div>
                <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 3 }}>ตั้งแต่วันที่</div>
                <input
                  type="date"
                  className="input num"
                  value={from}
                  onChange={(e) => setFrom(e.target.value)}
                />
              </div>
              <div>
                <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 3 }}>ถึงวันที่</div>
                <input
                  type="date"
                  className="input num"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              </div>
            </div>
            {(from || to) && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ marginTop: 6, paddingLeft: 0 }}
                onClick={() => {
                  setFrom('');
                  setTo('');
                }}
              >
                ล้างช่วงวันที่
              </button>
            )}
          </div>

          <div
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--bg)',
              border: '1px solid var(--border)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <div>
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>จำนวนไฟล์ที่ตรงเงื่อนไข</div>
              <div className="num" style={{ fontSize: 17, fontWeight: 700 }}>
                {loading ? 'กำลังคำนวณ...' : `${preview?.count ?? 0} ไฟล์`}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>ขนาดรวม</div>
              <div className="num" style={{ fontSize: 17, fontWeight: 700, color: 'var(--accent)' }}>
                {loading ? '...' : formatBytes(preview?.total_bytes ?? 0)}
              </div>
            </div>
          </div>

          <button
            className="btn btn-primary"
            onClick={handleDownload}
            disabled={loading || !preview || preview.count === 0}
          >
            <Download size={15} />
            ดาวน์โหลด ZIP ลงเครื่อง ({preview?.count ?? 0} ไฟล์)
          </button>
        </div>
      </div>
    </div>
  );
}
