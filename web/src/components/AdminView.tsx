import { useEffect, useMemo, useState } from 'react';
import { UserPlus, Trash2, RefreshCw, Save, Pencil, X, Check } from 'lucide-react';
import { AdminOverview, apiFetch, formatBytes, User } from '../api';

export function AdminView() {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  // Create form
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'user' | 'admin'>('user');
  const [quotaGb, setQuotaGb] = useState('50');

  // Inline edit state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDisplay, setEditDisplay] = useState('');
  const [editRole, setEditRole] = useState<'user' | 'admin'>('user');
  const [editQuotaGb, setEditQuotaGb] = useState('');
  const [editPassword, setEditPassword] = useState('');

  // Backup state
  const [backupEnabled, setBackupEnabled] = useState(false);
  const [backupDir, setBackupDir] = useState('');
  const [backingUp, setBackingUp] = useState(false);

  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const loadAll = async () => {
    try {
      const [ov, us] = await Promise.all([
        apiFetch<AdminOverview>('/api/admin/overview'),
        apiFetch<{ users: User[] }>('/api/admin/users'),
      ]);
      setOverview(ov);
      setBackupEnabled(ov.backup_enabled);
      setBackupDir(ov.backup_dir || '');
      setUsers(us.users || []);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.username.toLowerCase().includes(q) ||
        u.display_name.toLowerCase().includes(q)
    );
  }, [users, userSearch]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    try {
      const gb = parseFloat(quotaGb);
      const quota_bytes = !isNaN(gb) && gb > 0 ? Math.round(gb * 1024 ** 3) : null;
      await apiFetch('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username,
          display_name: displayName || username,
          password,
          role,
          quota_bytes,
        }),
      });
      setUsername('');
      setDisplayName('');
      setPassword('');
      setShowCreate(false);
      setMsg(`สร้างบัญชี @${username} เรียบร้อยแล้ว`);
      loadAll();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const startEdit = (u: User) => {
    setEditingId(u.id);
    setEditDisplay(u.display_name);
    setEditRole(u.role);
    setEditQuotaGb(u.quota_bytes ? (u.quota_bytes / 1024 ** 3).toFixed(1) : '');
    setEditPassword('');
  };

  const saveEdit = async (u: User) => {
    setErr('');
    setMsg('');
    try {
      const gb = parseFloat(editQuotaGb);
      const quota_bytes = !isNaN(gb) && gb > 0 ? Math.round(gb * 1024 ** 3) : null;
      await apiFetch(`/api/admin/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          display_name: editDisplay.trim() || u.display_name,
          role: editRole,
          quota_bytes,
          password: editPassword.trim() || undefined,
        }),
      });
      setEditingId(null);
      setMsg(`บันทึกการแก้ไขบัญชี @${u.username} แล้ว`);
      loadAll();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const handleDeleteUser = async (u: User) => {
    if (!window.confirm(`ยืนยันลบบัญชี @${u.username} และไฟล์ทั้งหมดของผู้ใช้นี้?`)) return;
    setErr('');
    try {
      await apiFetch(`/api/admin/users/${u.id}`, { method: 'DELETE' });
      setMsg(`ลบบัญชี @${u.username} แล้ว`);
      loadAll();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const handleSaveBackup = async () => {
    setErr('');
    setMsg('');
    try {
      await apiFetch('/api/admin/backup', {
        method: 'PUT',
        body: JSON.stringify({ backup_enabled: backupEnabled, backup_dir: backupDir }),
      });
      setMsg('บันทึกการตั้งค่าดิสก์สำรองแล้ว');
      loadAll();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const handleRunBackup = async () => {
    setErr('');
    setMsg('');
    setBackingUp(true);
    try {
      const res = await apiFetch<{ blobs_copied: number }>('/api/admin/backup/run', {
        method: 'POST',
      });
      setMsg(
        `สำรองฐานข้อมูล phai-sql และโคลนไฟล์เพิ่ม ${res.blobs_copied} รายการ (${new Date().toLocaleTimeString('th-TH')})`
      );
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBackingUp(false);
    }
  };

  const diskTotal = overview?.data_disk?.total_bytes ?? 0;
  const diskAvail = overview?.data_disk?.available_bytes ?? 0;
  const xenUsed = overview?.total_used_bytes ?? 0;
  const otherUsed = Math.max(0, diskTotal - diskAvail - xenUsed);
  const xenPct = diskTotal > 0 ? Math.min(100, (xenUsed / diskTotal) * 100) : 0;
  const otherPct = diskTotal > 0 ? Math.min(100 - xenPct, (otherUsed / diskTotal) * 100) : 0;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      {err && <div className="alert alert-err">{err}</div>}
      {msg && <div className="alert alert-ok">{msg}</div>}

      {/* Cute Admin Companion Strip */}
      <div className="panel">
        <div
          className="panel-body"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, padding: '12px 16px' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <img src="/art/mascot-buddy.jpg" alt="Admin Buddy" className="mascot-buddy" />
            <div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>ศูนย์ควบคุมหลังบ้าน XenDrive</div>
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                จัดการบัญชีผู้ใช้ จัดสรรพื้นที่ Quota ตรวจสอบฮาร์ดดิสก์ และควบคุมระบบสำรองข้อมูลสองชั้น
              </div>
            </div>
          </div>
          <img
            src="/art/mascot-day-rainbow.jpg"
            alt=""
            aria-hidden="true"
            className="banner-mascot"
            style={{ width: 48, height: 48, borderRadius: '50%' }}
          />
        </div>
      </div>

      {/* Telemetry Strip */}
      {overview && (
        <div className="metric-strip">
          <div className="metric-cell">
            <div className="metric-label">พื้นที่ที่ XenDrive ใช้งาน</div>
            <div className="metric-val">{formatBytes(overview.total_used_bytes)}</div>
            <div className="metric-sub">{overview.file_count} ไฟล์</div>
          </div>
          <div className="metric-cell">
            <div className="metric-label">พื้นที่ว่างบนดิสก์หลัก</div>
            <div className="metric-val" style={{ color: 'var(--ok)' }}>
              {overview.data_disk ? formatBytes(overview.data_disk.available_bytes) : '—'}
            </div>
            <div className="metric-sub">
              จากทั้งหมด {overview.data_disk ? formatBytes(overview.data_disk.total_bytes) : '—'}
            </div>
          </div>
          <div className="metric-cell">
            <div className="metric-label">โควต้าที่จัดสรรรวม</div>
            <div className="metric-val">{formatBytes(overview.allocated_quota_bytes)}</div>
            <div className="metric-sub">เฉพาะบัญชีที่จำกัดพื้นที่</div>
          </div>
          <div className="metric-cell">
            <div className="metric-label">บัญชีผู้ใช้ในระบบ</div>
            <div className="metric-val">{overview.user_count}</div>
            <div className="metric-sub">
              {overview.lan_ip ? `http://${overview.lan_ip}:${overview.port}` : `พอร์ต ${overview.port}`}
            </div>
          </div>
        </div>
      )}

      {/* User & Quota Management Table */}
      <div className="panel">
        <div className="panel-header" style={{ flexWrap: 'wrap' }}>
          <h2 className="panel-title">บัญชีผู้ใช้และการจัดสรรพื้นที่ (Quota)</h2>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              className="input"
              style={{ width: 200 }}
              placeholder="ค้นหาชื่อผู้ใช้..."
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
            />
            <button
              className="btn btn-primary"
              onClick={() => setShowCreate((v) => !v)}
            >
              <UserPlus size={15} />
              {showCreate ? 'ปิดฟอร์ม' : 'เพิ่มบัญชีผู้ใช้'}
            </button>
          </div>
        </div>

        {showCreate && (
          <form
            onSubmit={handleCreateUser}
            style={{
              padding: 14,
              borderBottom: '1px solid var(--border)',
              background: 'var(--bg)',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
              gap: 8,
            }}
          >
            <input
              className="input"
              placeholder="Username *"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              minLength={2}
            />
            <input
              className="input"
              placeholder="ชื่อที่แสดง"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
            <input
              className="input"
              type="password"
              placeholder="รหัสผ่าน (6+ ตัว) *"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
            />
            <input
              className="input num"
              type="number"
              step="0.5"
              min="0"
              placeholder="Quota GB (เว้นว่าง=ไม่จำกัด)"
              value={quotaGb}
              onChange={(e) => setQuotaGb(e.target.value)}
            />
            <select
              className="select"
              value={role}
              onChange={(e) => setRole(e.target.value as 'user' | 'admin')}
            >
              <option value="user">ผู้ใช้ทั่วไป</option>
              <option value="admin">ผู้ดูแลระบบ</option>
            </select>
            <button className="btn btn-primary" type="submit">
              บันทึกบัญชีใหม่
            </button>
          </form>
        )}

        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>บัญชี</th>
                <th>สิทธิ์</th>
                <th style={{ minWidth: 200 }}>พื้นที่ใช้งาน / โควต้า</th>
                <th style={{ textAlign: 'right' }}>ไฟล์</th>
                <th style={{ textAlign: 'right' }}>จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {filteredUsers.map((u) => {
                const isEditing = editingId === u.id;
                const used = u.usage_bytes ?? 0;
                const pct =
                  u.quota_bytes && u.quota_bytes > 0
                    ? Math.min(100, Math.round((used / u.quota_bytes) * 100))
                    : 0;

                if (isEditing) {
                  return (
                    <tr key={u.id} style={{ background: 'var(--accent-tint)' }}>
                      <td>
                        <input
                          className="input"
                          value={editDisplay}
                          onChange={(e) => setEditDisplay(e.target.value)}
                          placeholder="ชื่อที่แสดง"
                        />
                        <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 2 }}>
                          @{u.username}
                        </div>
                      </td>
                      <td>
                        <select
                          className="select"
                          value={editRole}
                          onChange={(e) => setEditRole(e.target.value as 'user' | 'admin')}
                        >
                          <option value="user">ผู้ใช้ทั่วไป</option>
                          <option value="admin">ผู้ดูแลระบบ</option>
                        </select>
                      </td>
                      <td>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                          <input
                            className="input num"
                            type="number"
                            step="0.5"
                            min="0"
                            value={editQuotaGb}
                            onChange={(e) => setEditQuotaGb(e.target.value)}
                            placeholder="GB (ว่าง=ไม่จำกัด)"
                          />
                          <input
                            className="input"
                            type="password"
                            value={editPassword}
                            onChange={(e) => setEditPassword(e.target.value)}
                            placeholder="รหัสผ่านใหม่ (ถ้าเปลี่ยน)"
                          />
                        </div>
                      </td>
                      <td className="num" style={{ textAlign: 'right' }}>
                        {u.file_count ?? 0}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button className="btn btn-primary btn-sm" onClick={() => saveEdit(u)}>
                            <Check size={14} /> บันทึก
                          </button>
                          <button className="btn btn-sm" onClick={() => setEditingId(null)}>
                            <X size={14} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                }

                return (
                  <tr key={u.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{u.display_name}</div>
                      <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>@{u.username}</div>
                    </td>
                    <td>{u.role === 'admin' ? 'ผู้ดูแลระบบ' : 'ผู้ใช้ทั่วไป'}</td>
                    <td>
                      <div
                        className="num"
                        style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}
                      >
                        <span>{formatBytes(used)}</span>
                        <span style={{ color: 'var(--ink-muted)' }}>
                          {u.quota_bytes ? `${formatBytes(u.quota_bytes)} (${pct}%)` : 'ไม่จำกัด'}
                        </span>
                      </div>
                      {u.quota_bytes && (
                        <div className="progress-track">
                          <div
                            className="progress-fill"
                            style={{
                              width: `${pct}%`,
                              background: pct >= 90 ? 'var(--danger)' : 'var(--accent)',
                            }}
                          />
                        </div>
                      )}
                    </td>
                    <td className="num" style={{ textAlign: 'right' }}>
                      {u.file_count ?? 0}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'inline-flex', gap: 6 }}>
                        <button className="btn btn-sm" onClick={() => startEdit(u)}>
                          <Pencil size={13} /> แก้ไข
                        </button>
                        <button className="btn btn-danger btn-sm" onClick={() => handleDeleteUser(u)}>
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredUsers.length === 0 && (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', color: 'var(--ink-muted)', padding: 24 }}>
                    ไม่พบบัญชีผู้ใช้ที่ค้นหา
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Storage & Disk Allocation */}
      {overview && (
        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">การจัดสรรพื้นที่ดิสก์บนเครื่องเซิร์ฟเวอร์</h2>
            <span className="num" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
              {overview.data_dir}
            </span>
          </div>
          <div className="panel-body" style={{ display: 'grid', gap: 14 }}>
            {overview.data_disk && (
              <div>
                <div
                  className="num"
                  style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}
                >
                  <span>
                    ดิสก์หลัก ({overview.data_disk.mount_point}) — XenDrive {formatBytes(xenUsed)} •
                    ไฟล์อื่น {formatBytes(otherUsed)}
                  </span>
                  <span style={{ color: 'var(--ok)', fontWeight: 600 }}>
                    ว่าง {formatBytes(diskAvail)}
                  </span>
                </div>
                <div className="progress-track" style={{ height: 10 }}>
                  <div className="progress-fill" style={{ width: `${xenPct}%` }} title="XenDrive" />
                  <div className="progress-fill-muted" style={{ width: `${otherPct}%` }} title="ไฟล์อื่นบนดิสก์" />
                </div>
              </div>
            )}

            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>ไดรฟ์</th>
                    <th>ระบบไฟล์</th>
                    <th style={{ textAlign: 'right' }}>พื้นที่ว่าง</th>
                    <th style={{ textAlign: 'right' }}>ความจุรวม</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.disks.map((d) => (
                    <tr key={d.mount_point}>
                      <td style={{ fontWeight: 600 }}>{d.mount_point}</td>
                      <td style={{ color: 'var(--ink-muted)' }}>{d.file_system || '—'}</td>
                      <td className="num" style={{ textAlign: 'right', color: 'var(--ok)' }}>
                        {formatBytes(d.available_bytes)}
                      </td>
                      <td className="num" style={{ textAlign: 'right' }}>
                        {formatBytes(d.total_bytes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Dual-Layer Backup */}
      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">สำรองข้อมูลสองชั้น (Dual-Layer Backup)</h2>
          <span style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
            <span className={`status-dot ${backupEnabled ? 'status-ok' : 'status-off'}`} />
            {backupEnabled ? 'เปิดใช้งาน' : 'ปิดอยู่'}
          </span>
        </div>
        <div className="panel-body form-grid">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
            <input
              type="checkbox"
              checked={backupEnabled}
              onChange={(e) => setBackupEnabled(e.target.checked)}
            />
            โคลนไฟล์และสำรองฐานข้อมูล phai-sql (.phdb) ไปยังไดรฟ์สำรองอัตโนมัติ
          </label>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              className="input"
              style={{ flex: 1, minWidth: 220 }}
              value={backupDir}
              onChange={(e) => setBackupDir(e.target.value)}
              placeholder="พาธโฟลเดอร์บนดิสก์สำรอง เช่น E:\XenDriveBackup"
            />
            <button className="btn btn-primary" onClick={handleSaveBackup}>
              <Save size={14} /> บันทึกการตั้งค่า
            </button>
            <button
              className="btn"
              onClick={handleRunBackup}
              disabled={!backupEnabled || backingUp}
            >
              <RefreshCw size={14} />
              {backingUp ? 'กำลังสำรอง...' : 'สำรองข้อมูลทันที'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
