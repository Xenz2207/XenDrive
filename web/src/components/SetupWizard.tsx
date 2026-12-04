import { useEffect, useState } from 'react';
import { Sun, Moon, ShieldCheck } from 'lucide-react';
import { apiFetch, DiskInfo, formatBytes, setToken, User } from '../api';

interface Props {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onComplete: (user: User) => void;
}

export function SetupWizard({ theme, onToggleTheme, onComplete }: Props) {
  const [disks, setDisks] = useState<DiskInfo[]>([]);
  const [dataDir, setDataDir] = useState('./data');
  const [adminUsername, setAdminUsername] = useState('admin');
  const [adminDisplayName, setAdminDisplayName] = useState('ผู้ดูแลระบบ');
  const [adminPassword, setAdminPassword] = useState('');
  const [backupEnabled, setBackupEnabled] = useState(false);
  const [backupDir, setBackupDir] = useState('');
  const [lanIp, setLanIp] = useState<string | null>(null);
  const [port, setPort] = useState(8080);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch<{
      disks: DiskInfo[];
      default_data_dir: string;
      lan_ip: string | null;
      port: number;
    }>('/api/setup/status')
      .then((res) => {
        setDisks(res.disks || []);
        setLanIp(res.lan_ip);
        setPort(res.port);
        if (res.default_data_dir) setDataDir(res.default_data_dir);
      })
      .catch((e) => setError(e.message));
  }, []);

  const pickDisk = (mount: string) => {
    const sep = mount.includes('\\') ? '\\' : '/';
    const clean = mount.endsWith(sep) ? mount : `${mount}${sep}`;
    setDataDir(`${clean}XenDriveData`);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch<{ token: string; user: User }>('/api/setup/init', {
        method: 'POST',
        body: JSON.stringify({
          data_dir: dataDir,
          admin_username: adminUsername,
          admin_display_name: adminDisplayName,
          admin_password: adminPassword,
          backup_enabled: backupEnabled,
          backup_dir: backupDir,
        }),
      });
      setToken(res.token);
      onComplete(res.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="center-page">
      <div className="setup-sheet">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <img
              src={theme === 'light' ? '/art/mascot-day-rainbow.jpg' : '/art/mascot-cloud.jpg'}
              alt="XenDrive"
              className="mascot-mini"
              style={{ width: 48, height: 48 }}
            />
            <div>
              <h1 style={{ margin: 0, fontSize: 18 }}>ตั้งค่า XenDrive Server ครั้งแรก</h1>
              <div style={{ color: 'var(--ink-muted)', fontSize: 12 }}>
                เลือกไดรฟ์จัดเก็บฐานข้อมูลเข้ารหัสและสร้างบัญชีผู้ดูแลระบบ
                {lanIp && ` • LAN: http://${lanIp}:${port}`}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <img
              src={theme === 'light' ? '/art/mascot-day-kitty.jpg' : '/art/mascot-buddy.jpg'}
              alt=""
              aria-hidden="true"
              className="mascot-mini"
              style={{ width: 38, height: 38, borderColor: 'var(--coral)' }}
            />
            <button className="btn btn-sm" onClick={onToggleTheme}>
              {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
            </button>
          </div>
        </div>

        {error && <div className="alert alert-err">{error}</div>}

        <form onSubmit={handleSubmit} className="form-grid">
          <div className="field">
            <label>เลือกไดรฟ์บนเครื่องนี้</label>
            <div className="disk-grid">
              {disks.map((d) => {
                const selected = dataDir.toLowerCase().startsWith(d.mount_point.toLowerCase());
                const pct = d.total_bytes > 0 ? Math.round((d.used_bytes / d.total_bytes) * 100) : 0;
                return (
                  <button
                    type="button"
                    key={d.mount_point}
                    className={`disk-option ${selected ? 'selected' : ''}`}
                    onClick={() => pickDisk(d.mount_point)}
                  >
                    <div style={{ fontWeight: 700, fontSize: 13 }}>{d.mount_point}</div>
                    <div className="num" style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 2 }}>
                      ว่าง {formatBytes(d.available_bytes)} / {formatBytes(d.total_bytes)}
                    </div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ width: `${pct}%` }} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="field">
            <label>โฟลเดอร์เก็บข้อมูลหลัก</label>
            <input
              className="input"
              value={dataDir}
              onChange={(e) => setDataDir(e.target.value)}
              placeholder="D:\XenDriveData"
              required
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div className="field">
              <label>ชื่อบัญชีผู้ดูแลระบบ (Username)</label>
              <input
                className="input"
                value={adminUsername}
                onChange={(e) => setAdminUsername(e.target.value)}
                required
                minLength={3}
              />
            </div>
            <div className="field">
              <label>ชื่อที่แสดง</label>
              <input
                className="input"
                value={adminDisplayName}
                onChange={(e) => setAdminDisplayName(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="field">
            <label>รหัสผ่านผู้ดูแลระบบ (อย่างน้อย 6 ตัวอักษร)</label>
            <input
              className="input"
              type="password"
              value={adminPassword}
              onChange={(e) => setAdminPassword(e.target.value)}
              required
              minLength={6}
            />
          </div>

          <div className="field">
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', color: 'var(--ink)' }}>
              <input
                type="checkbox"
                checked={backupEnabled}
                onChange={(e) => setBackupEnabled(e.target.checked)}
              />
              เปิดสำรองข้อมูลสองชั้นไปยังไดรฟ์สำรอง
            </label>
            {backupEnabled && (
              <input
                className="input"
                style={{ marginTop: 6 }}
                value={backupDir}
                onChange={(e) => setBackupDir(e.target.value)}
                placeholder="เช่น E:\XenDriveBackup"
                required={backupEnabled}
              />
            )}
          </div>

          <button className="btn btn-mint" type="submit" disabled={loading}>
            <ShieldCheck size={16} />
            {loading ? 'กำลังสร้างฐานข้อมูล...' : 'บันทึกและเริ่มใช้งาน XenDrive'}
          </button>
        </form>
      </div>
    </div>
  );
}
