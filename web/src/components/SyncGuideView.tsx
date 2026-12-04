import { useEffect, useState } from 'react';
import { Copy, Check, Trash2, KeyRound } from 'lucide-react';
import {
  apiFetch,
  DISCOVERY_URL,
  getActiveNodeInfo,
  getPermanentSyncBaseUrl,
  getPermanentSyncUploadUrl,
  SyncToken,
} from '../api';

declare global {
  interface Window {
    XenDriveAndroid?: {
      isAutoSyncEnabled: () => boolean;
      setAutoSyncEnabled: (enabled: boolean) => void;
      configureSync: (serverUrl: string, syncToken: string) => void;
      triggerSyncNow: () => void;
    };
  }
}

export function SyncGuideView() {
  const [tokens, setTokens] = useState<SyncToken[]>([]);
  const [label, setLabel] = useState('iPhone / Android Wi-Fi Sync');
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [androidSync, setAndroidSync] = useState(() =>
    Boolean(window.XenDriveAndroid?.isAutoSyncEnabled?.())
  );
  const [msg, setMsg] = useState('');
  const [pinToNode, setPinToNode] = useState(false);

  const loadTokens = () => {
    apiFetch<{ tokens: SyncToken[] }>('/api/sync/tokens')
      .then((res) => setTokens(res.tokens || []))
      .catch(() => {});
  };

  useEffect(() => {
    loadTokens();
  }, []);

  const nodeInfo = getActiveNodeInfo();
  const pinnedNodeId = pinToNode ? nodeInfo.node_id : null;
  const iosUploadUrl = getPermanentSyncUploadUrl(newToken || 'YOUR_SYNC_KEY', pinnedNodeId);

  const handleCreate = async () => {
    const res = await apiFetch<{ token: string }>('/api/sync/tokens', {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
    setNewToken(res.token);
    if (window.XenDriveAndroid) {
      window.XenDriveAndroid.configureSync(getPermanentSyncBaseUrl(), res.token);
    }
    loadTokens();
  };

  const handleDelete = async (id: number) => {
    await apiFetch(`/api/sync/tokens/${id}`, { method: 'DELETE' });
    loadTokens();
  };

  const copyUrl = async () => {
    await navigator.clipboard.writeText(iosUploadUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const toggleAndroidSync = (enabled: boolean) => {
    setAndroidSync(enabled);
    if (window.XenDriveAndroid) {
      window.XenDriveAndroid.setAutoSyncEnabled(enabled);
      setMsg(enabled ? 'เปิดอัปโหลดอัตโนมัติเมื่อต่อ Wi-Fi แล้ว' : 'ปิดอัปโหลดอัตโนมัติแล้ว');
    }
  };

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {/* Cute Sync Companion */}
      <div className="panel">
        <div className="panel-body" style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '12px 16px' }}>
          <img src="/art/mascot-buddy.jpg" alt="Sync Buddy" className="mascot-buddy" />
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>สำรองรูปและวิดีโออัตโนมัติเมื่อต่อ Wi-Fi</div>
            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
              รองรับทั้ง Android APK และ iPhone Shortcuts พร้อมกันไฟล์ซ้ำด้วย SHA-256
            </div>
          </div>
        </div>
      </div>

      {/* Sync Keys */}
      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">กุญแจซิงค์อุปกรณ์ (Sync Keys)</h2>
        </div>
        <div className="panel-body">
          <p style={{ color: 'var(--ink-muted)', fontSize: 13, marginTop: 0 }}>
            ใช้ผูกกับ Android APK หรือ iPhone Shortcuts ระบบจะอ่านวัน-เวลาถ่ายจริง (EXIF/MOV) และข้ามไฟล์ซ้ำด้วย SHA-256 อัตโนมัติ
          </p>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
            <input
              className="input"
              style={{ maxWidth: 300 }}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="ชื่ออุปกรณ์ เช่น iPhone 16 Pro"
            />
            <button className="btn btn-primary" onClick={handleCreate}>
              <KeyRound size={14} /> สร้าง Sync Key ใหม่
            </button>
          </div>

          {DISCOVERY_URL && nodeInfo.node_id && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--ink-secondary)', marginBottom: 10, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={pinToNode}
                onChange={(e) => setPinToNode(e.target.checked)}
              />
              เจาะจงส่งเฉพาะเครื่องนี้ ({nodeInfo.hostname || nodeInfo.node_id}) แทนการส่งเข้าเครื่องที่ออนไลน์อัตโนมัติ
            </label>
          )}

          {newToken && (
            <div className="alert alert-ok" style={{ display: 'grid', gap: 8 }}>
              <div style={{ fontWeight: 700 }}>
                Permanent Sync URL (URL ถาวรตลอดกาล — ไม่ต้องแก้ iPhone Shortcuts ใหม่แม้รีสตาร์ทหรือย้ายเครื่อง):
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input className="input" readOnly value={iosUploadUrl} />
                <button className="btn btn-primary" onClick={copyUrl}>
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  {copied ? 'คัดลอกแล้ว' : 'คัดลอก URL'}
                </button>
              </div>
            </div>
          )}

          {tokens.length > 0 && (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>ชื่ออุปกรณ์</th>
                    <th>Key Prefix</th>
                    <th>ใช้งานล่าสุด</th>
                    <th style={{ textAlign: 'right' }}>จัดการ</th>
                  </tr>
                </thead>
                <tbody>
                  {tokens.map((t) => (
                    <tr key={t.id}>
                      <td style={{ fontWeight: 500 }}>{t.label}</td>
                      <td><code>{t.token_prefix}</code></td>
                      <td className="num" style={{ color: 'var(--ink-muted)' }}>
                        {t.last_used_at ? new Date(t.last_used_at).toLocaleString('th-TH') : 'ยังไม่เคยใช้'}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button className="btn btn-danger btn-sm" onClick={() => handleDelete(t.id)}>
                          <Trash2 size={13} /> ยกเลิก
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Android APK */}
      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">Android APK — สำรองอัตโนมัติเมื่อต่อ Wi-Fi</h2>
        </div>
        <div className="panel-body">
          {msg && <div className="alert alert-ok">{msg}</div>}
          {window.XenDriveAndroid ? (
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={androidSync}
                  onChange={(e) => toggleAndroidSync(e.target.checked)}
                />
                เปิดอัปโหลดรูปและวิดีโอใหม่อัตโนมัติเฉพาะตอนต่อ Wi-Fi
              </label>
              <button
                className="btn"
                onClick={() => {
                  window.XenDriveAndroid?.triggerSyncNow();
                  setMsg('สั่งซิงค์รูปและวิดีโอตอนนี้แล้ว');
                }}
              >
                ซิงค์ทันที
              </button>
            </div>
          ) : (
            <p style={{ color: 'var(--ink-secondary)', fontSize: 13, margin: 0 }}>
              ติดตั้ง <code>XenDrive.apk</code> ลงมือถือ Android แล้วเข้าสู่ระบบเพื่อเปิดสวิตช์ซิงค์ Wi-Fi พื้นหลัง (ใช้ Android <code>JobScheduler</code> อัปโหลดเฉพาะเครือข่าย Wi-Fi Unmetered)
            </p>
          )}
        </div>
      </div>

      {/* iPhone Guide */}
      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">คู่มือตั้งค่าสำรองข้อมูลอัตโนมัติบน iPhone / iPad เมื่อต่อ Wi-Fi</h2>
        </div>
        <div className="panel-body">
          <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 1.8, fontSize: 13, color: 'var(--ink-secondary)' }}>
            <li>
              <strong>เพิ่มแอปลงหน้าจอโฮม (PWA):</strong> เปิดลิงก์เว็บนี้ด้วย <strong>Safari</strong> → แตะ <strong>แชร์ (Share)</strong> → เลือก <strong>เพิ่มไปยังหน้าจอโฮม (Add to Home Screen)</strong>
            </li>
            <li>
              <strong>สร้าง Sync URL:</strong> กดปุ่ม <strong>สร้าง Sync Key ใหม่</strong> ด้านบน แล้วกด <strong>คัดลอก URL</strong>
            </li>
            <li>
              <strong>สร้าง Automation เมื่อต่อ Wi-Fi:</strong> เปิดแอป <strong>คำสั่งลัด (Shortcuts)</strong> → แท็บ <strong>การทำงานอัตโนมัติ (Automation)</strong> → กด <strong>+</strong> → เลือก <strong>Wi-Fi</strong> → เลือกชื่อ Wi-Fi → ตั้งเป็น <strong>ทำงานทันที (Run Immediately)</strong> → สร้างการทำงานว่างเปล่าใหม่
            </li>
            <li>
              <strong>เพิ่ม 3 บล็อกคำสั่งตามลำดับ:</strong>
              <ul style={{ marginTop: 4 }}>
                <li><strong>1) ค้นหารูปภาพ (Find Photos):</strong> กรอง <em>วันที่สร้าง อยู่ในช่วง 7 วันล่าสุด</em> (จำกัด 50 รายการ)</li>
                <li><strong>2) ทำซ้ำกับแต่ละรายการ (Repeat with Each):</strong> ใส่ผลลัพธ์จากข้อ 1</li>
                <li><strong>3) รับเนื้อหาของ URL (Get Contents of URL):</strong> วาง Sync URL → Method: <code>POST</code> → Request Body: <code>File</code> → File: <code>Repeat Item</code></li>
              </ul>
            </li>
            <li>
              เสร็จสิ้น ทุกครั้งที่ iPhone ต่อ Wi-Fi ที่เลือกไว้ รูปและวิดีโอใหม่จะถูกสำรองขึ้นเซิร์ฟเวอร์อัตโนมัติโดยไม่ซ้ำไฟล์เดิม
            </li>
          </ol>
        </div>
      </div>
    </div>
  );
}
