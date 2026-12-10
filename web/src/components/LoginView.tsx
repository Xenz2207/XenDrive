import { useState } from 'react';
import { Globe, Sun, Moon, LogIn } from 'lucide-react';
import { ActiveNodeInfo, apiFetch, clearManualServerOverride, getServerUrl, setServerUrl, setToken, User } from '../api';

interface Props {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  nodeInfo: ActiveNodeInfo | null;
  nodes: ActiveNodeInfo[];
  onSelectNode: (nodeId: string) => void;
  onLogin: (user: User) => void;
  onServerChange: () => void;
}

export function LoginView({ theme, onToggleTheme, nodeInfo, nodes, onSelectNode, onLogin, onServerChange }: Props) {
  const [serverInput, setServerInput] = useState(getServerUrl());
  const [showServer, setShowServer] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [connectionError, setConnectionError] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setConnectionError(false);
    setLoading(true);
    try {
      const res = await apiFetch<{ token: string; user: User }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      setToken(res.token);
      onLogin(res.user);
    } catch (err) {
      const unreachable = err instanceof TypeError;
      setConnectionError(unreachable);
      setError(unreachable ? 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาค้นหาเครื่องอีกครั้ง' : (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="center-page">
      <div className="auth-sheet">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
          <span className="node-pill">
            <span className="status-dot status-ok" style={{ marginRight: 0 }} />
            {nodeInfo?.hostname || 'Connected'}
          </span>
          <button className="btn btn-sm" onClick={onToggleTheme}>
            {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
            {theme === 'light' ? 'โหมดมืด' : 'โหมดสว่าง'}
          </button>
        </div>

        <div style={{ textAlign: 'center', marginBottom: 18 }}>
          <div className="sheet-sticker-row">
            <img
              src={theme === 'light' ? '/art/mascot-day-rainbow.jpg' : '/art/mascot-cloud.jpg'}
              alt="XenDrive"
              className="mascot-sticker"
            />
            <img
              src={theme === 'light' ? '/art/mascot-day-kitty.jpg' : '/art/mascot-buddy.jpg'}
              alt="XenDrive Companion"
              className="mascot-sticker"
            />
          </div>
          <h1 style={{ margin: '10px 0 4px', fontSize: 20 }}>ยินดีต้อนรับสู่ XenDrive</h1>
          <p style={{ color: 'var(--ink-muted)', fontSize: 13, margin: 0 }}>
            คลาวด์ส่วนตัวบนเครื่องของคุณ (Rust + phai-sql)
          </p>
        </div>

        {error && <div className="alert alert-err">{error}</div>}
        {connectionError && (
          <button type="button" className="btn" onClick={() => {
            clearManualServerOverride();
            setToken(null);
            onServerChange();
          }}>ค้นหาเซิร์ฟเวอร์อีกครั้ง</button>
        )}

        <form onSubmit={handleSubmit} className="form-grid">
          {nodes.length > 0 && (
            <div className="field">
              <label>เครื่องเซิร์ฟเวอร์ที่เชื่อมต่อ ({nodes.filter((n) => n.online).length} เครื่องออนไลน์)</label>
              <select
                className="select"
                value={nodeInfo?.node_id || ''}
                onChange={(e) => onSelectNode(e.target.value)}
              >
                {nodes.map((n) => (
                  <option key={n.node_id || n.hostname} value={n.node_id || ''}>
                    {n.online ? '● ออนไลน์ — ' : '○ ออฟไลน์ — '}
                    {n.hostname || n.node_id}
                    {n.lan_ip ? ` (${n.lan_ip})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="field">
            <label>ชื่อผู้ใช้</label>
            <input
              className="input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
            />
          </div>

          <div className="field">
            <label>รหัสผ่าน</label>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </div>

          <button className="btn btn-sky" type="submit" disabled={loading}>
            <LogIn size={16} />
            {loading ? 'กำลังตรวจสอบ...' : 'เข้าสู่ระบบ'}
          </button>

          <div style={{ paddingTop: 10, borderTop: '1px solid var(--border)' }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ paddingLeft: 0 }}
              onClick={() => setShowServer((v) => !v)}
            >
              <Globe size={13} />
              {showServer ? 'ซ่อน URL เซิร์ฟเวอร์' : 'สลับ URL เซิร์ฟเวอร์เอง'}
            </button>
            {showServer && (
              <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                <input
                  className="input"
                  value={serverInput}
                  onChange={(e) => setServerInput(e.target.value)}
                  placeholder="https://... หรือเว้นว่างเพื่อใช้ Auto-Discovery"
                />
                <button
                  type="button"
                  className="btn btn-mint"
                  onClick={() => {
                    if (serverInput.trim()) setServerUrl(serverInput);
                    else clearManualServerOverride();
                    onServerChange();
                  }}
                >
                  สลับ
                </button>
              </div>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
