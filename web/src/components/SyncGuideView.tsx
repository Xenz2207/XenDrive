import { useEffect, useState } from 'react';
import { Copy, Check, Trash2, KeyRound } from 'lucide-react';
import {
  apiFetch,
  DISCOVERY_URL,
  getActiveNodeInfo,
  getEffectiveServerUrl,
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
  const nodeInfo = getActiveNodeInfo();
  const defaultDirect = nodeInfo.lan_ip
    ? `http://${nodeInfo.lan_ip}:8080`
    : getEffectiveServerUrl();

  const [tokens, setTokens] = useState<SyncToken[]>([]);
  const [label, setLabel] = useState('iPhone / Android Wi-Fi Sync');
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [androidSync, setAndroidSync] = useState(() =>
    Boolean(window.XenDriveAndroid?.isAutoSyncEnabled?.())
  );
  const [msg, setMsg] = useState('');
  const [pinToNode, setPinToNode] = useState(false);
  const [syncMode, setSyncMode] = useState<'cloud' | 'direct'>('cloud');
  const [directHost, setDirectHost] = useState(defaultDirect);

  const loadTokens = () => {
    apiFetch<{ tokens: SyncToken[] }>('/api/sync/tokens')
      .then((res) => setTokens(res.tokens || []))
      .catch(() => {});
  };

  useEffect(() => {
    loadTokens();
  }, []);

  const pinnedNodeId = pinToNode ? nodeInfo.node_id : null;
  const activeKey = newToken || 'YOUR_SYNC_KEY';
  const cleanDirectHost = directHost.trim().replace(/\/+$/, '') || defaultDirect;

  const iosUploadUrl =
    syncMode === 'cloud'
      ? getPermanentSyncUploadUrl(activeKey, pinnedNodeId)
      : `${cleanDirectHost}/api/ios/upload?key=${encodeURIComponent(activeKey)}`;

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
              Android ซิงค์แบบ Chunked 4 MB (ไม่จำกัดขนาดวิดีโอ) • iPhone เลือกได้ทั้งโหมด Cloud ถาวร และ LAN/Tailscale ตรง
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
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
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

          {/* Dual URL Mode Selector */}
          <div style={{ display: 'grid', gap: 10, marginBottom: 12 }}>
            <div className="segmented" style={{ width: 'fit-content' }}>
              <button
                type="button"
                className={syncMode === 'cloud' ? 'active' : ''}
                onClick={() => setSyncMode('cloud')}
              >
                Cloud ถาวร (ทุกที่ • ≤ 100 MB)
              </button>
              <button
                type="button"
                className={syncMode === 'direct' ? 'active' : ''}
                onClick={() => setSyncMode('direct')}
              >
                LAN / Tailscale ตรง (&gt; 100 MB ไม่จำกัด)
              </button>
            </div>

            {syncMode === 'cloud' && DISCOVERY_URL && nodeInfo.node_id && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--ink-secondary)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={pinToNode}
                  onChange={(e) => setPinToNode(e.target.checked)}
                />
                เจาะจงส่งเฉพาะเครื่องนี้ ({nodeInfo.hostname || nodeInfo.node_id}) แทนการส่งเข้าเครื่องที่ออนไลน์อัตโนมัติ
              </label>
            )}

            {syncMode === 'direct' && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>ที่อยู่เซิร์ฟเวอร์ตรง:</span>
                <input
                  className="input"
                  style={{ maxWidth: 320 }}
                  value={directHost}
                  onChange={(e) => setDirectHost(e.target.value)}
                  placeholder="http://192.168.1.113:8080 หรือ http://xenz-desk:8080"
                />
              </div>
            )}
          </div>

          {newToken && (
            <div className="alert alert-ok" style={{ display: 'grid', gap: 8 }}>
              <div style={{ fontWeight: 700 }}>
                {syncMode === 'cloud'
                  ? 'Permanent Cloud Sync URL (URL ถาวรตลอดกาล — ไม่ต้องแก้ Shortcuts ใหม่แม้รีสตาร์ท/ย้ายเครื่อง):'
                  : 'Direct LAN / Tailscale URL (ส่งไฟล์ใหญ่เกิน 100 MB และวิดีโอ 4K ได้ไม่จำกัดขนาด):'}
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
          <h2 className="panel-title">Android APK — สำรองอัตโนมัติแบบ Chunked 4 MB (ไม่จำกัดขนาด)</h2>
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
              ติดตั้ง <code>XenDrive.apk</code> ลงมือถือ Android แล้วเข้าสู่ระบบเพื่อเปิดสวิตช์ซิงค์ Wi-Fi พื้นหลัง
              แอปจะถาม URL เซิร์ฟเวอร์ล่าสุดจาก Discovery แล้วหั่นไฟล์ส่งทีละ 4 MB จึงซิงค์วิดีโอขนาดเกิน 100 MB – หลาย GB ได้โดยไม่ติดลิมิต Cloudflare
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
              <strong>สร้าง Sync URL:</strong> กด <strong>สร้าง Sync Key ใหม่</strong> ด้านบน (เลือกโหมด <em>Cloud ถาวร</em> สำหรับรูป/คลิปทั่วไป ≤100 MB หรือโหมด <em>LAN / Tailscale ตรง</em> สำหรับวิดีโอเกิน 100 MB) แล้วกด <strong>คัดลอก URL</strong>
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
              <strong>เคล็ดลับวิดีโอใหญ่เกิน 100 MB:</strong> หากใช้โหมด Cloud ถาวร แนะนำให้อัปโหลดคลิป 4K ยาว ๆ ผ่านไอคอนหน้าจอโฮม (PWA) ซึ่งใช้ระบบหั่นไฟล์ 4 MB อัปโหลดได้ไม่จำกัดขนาด หรือติดตั้ง <strong>Tailscale</strong> แล้วใช้โหมด URL ตรงใน Shortcuts ครับ
            </li>
          </ol>
        </div>
      </div>
    </div>
  );
}
