import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Image as ImageIcon,
  Film,
  FileText,
  Layers,
  Upload,
  Download,
  Wifi,
  Shield,
  LogOut,
  Search,
  Trash2,
  X,
  LayoutGrid,
  List,
  Sun,
  Moon,
  RefreshCw,
  FolderUp,
  Folder,
  FolderPlus,
  FolderInput,
} from 'lucide-react';
import {
  ActiveNodeInfo,
  apiFetch,
  clearManualServerOverride,
  dateKey,
  discoverActiveServer,
  fileContentUrl,
  FileItem,
  FolderItem,
  folderPath,
  formatBytes,
  formatDateHeading,
  formatDateTime,
  getAvailableNodes,
  getToken,
  MeResponse,
  selectNode,
  setServerUrl,
  setToken,
  uploadFileChunked,
  uploadFolderFiles,
  User,
} from './api';
import { SetupWizard } from './components/SetupWizard';
import { LoginView } from './components/LoginView';
import { FolderDialog } from './components/FolderDialog';
import { ExportModal } from './components/ExportModal';
import { SyncGuideView } from './components/SyncGuideView';
import { AdminView } from './components/AdminView';

type Tab = 'all' | 'photo' | 'video' | 'file' | 'sync' | 'admin';

export function useTheme() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
  );
  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    localStorage.setItem('xendrive_theme', next);
  };
  return { theme, toggleTheme };
}

export function App() {
  const { theme, toggleTheme } = useTheme();
  const [bootState, setBootState] = useState<'loading' | 'offline' | 'setup' | 'login' | 'ready'>('loading');
  const [nodeInfo, setNodeInfo] = useState<ActiveNodeInfo | null>(null);
  const [nodes, setNodes] = useState<ActiveNodeInfo[]>([]);
  const [manualUrl, setManualUrl] = useState('');
  const [me, setMe] = useState<MeResponse | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [files, setFiles] = useState<FileItem[]>([]);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [activeFolderId, setActiveFolderId] = useState('');
  const [selection, setSelection] = useState<number[]>([]);
  const [folderAction, setFolderAction] = useState<'create' | FileItem[] | null>(null);
  const [folderNotice, setFolderNotice] = useState('');
  const listRevision = useRef(0);
  const currentFolder = folders.find(f => String(f.id) === activeFolderId);
  const selectedFiles = files.filter(f => selection.includes(f.id));
  const childFolders = folders.filter(f => f.parent_id === (currentFolder?.id ?? null));

  function fileCheck(file: FileItem) {
    return <input type="checkbox" aria-label={'เลือก ' + file.name} checked={selection.includes(file.id)}
      onChange={e => {
        const checked = e.target.checked;
        setSelection(ids => checked ? [...ids, file.id] : ids.filter(id => id !== file.id));
      }} />;
  }
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'created_desc' | 'created_asc' | 'name_asc' | 'size_desc'>('created_desc');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [showExport, setShowExport] = useState(false);
  const [previewItem, setPreviewItem] = useState<FileItem | null>(null);
  const [uploadStatus, setUploadStatus] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const boot = async () => {
    setBootState('loading');
    const info = await discoverActiveServer();
    setNodeInfo(info);
    setNodes(getAvailableNodes());
    if (!info.online) {
      setBootState('offline');
      return;
    }
    try {
      const health = await apiFetch<{ setup_complete: boolean }>('/api/health');
      if (!health.setup_complete) {
        setBootState('setup');
        return;
      }
      if (!getToken()) {
        setBootState('login');
        return;
      }
      const meRes = await apiFetch<MeResponse>('/api/auth/me');
      setMe(meRes);
      setBootState('ready');
    } catch {
      if (info.mode === 'discovered' || info.mode === 'manual') {
        setBootState('login');
      } else {
        setBootState('login');
      }
    }
  };

  useEffect(() => {
    boot();
  }, []);

  const refreshMe = async () => {
    const meRes = await apiFetch<MeResponse>('/api/auth/me');
    setMe(meRes);
  };

  const loadFiles = async () => {
    if (tab === 'sync' || tab === 'admin') return;
    const revision = ++listRevision.current;
    setLoadingFiles(true);
    try {
      const qs = new URLSearchParams({ category: tab, sort });
      if (search.trim()) qs.set('q', search.trim());
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      if (activeFolderId) qs.set('folder_id', activeFolderId);
      const [res, folderRes] = await Promise.all([
        apiFetch<{ files: FileItem[] }>(`/api/files?${qs.toString()}`),
        apiFetch<{ folders: FolderItem[] }>('/api/folders'),
      ]);
      if (revision !== listRevision.current) return;
      setFiles(res.files || []);
      setSelection(ids => ids.filter(id => res.files.some(f => f.id === id)));
      setFolders(folderRes.folders || []);
    } catch {
      if (revision === listRevision.current) setFiles([]);
    } finally {
      if (revision === listRevision.current) setLoadingFiles(false);
    }
  };

  useEffect(() => {
    setSelection([]);
    setFolderAction(null);
    setFolderNotice('');
    if (bootState === 'ready') {
      loadFiles();
    }
  }, [bootState, tab, sort, fromDate, toDate, activeFolderId]);

  const groupedFiles = useMemo(() => {
    const groups: { key: string; label: string; items: FileItem[] }[] = [];
    const map = new Map<string, { key: string; label: string; items: FileItem[] }>();
    for (const f of files) {
      const k = dateKey(f.created_ts);
      let g = map.get(k);
      if (!g) {
        g = { key: k, label: formatDateHeading(f.created_ts), items: [] };
        map.set(k, g);
        groups.push(g);
      }
      g.items.push(f);
    }
    return groups;
  }, [files]);

  const handleUploadFiles = async (fileList: FileList | null, directory = false) => {
    if (!fileList || fileList.length === 0 || isUploading) return;
    const arr = Array.from(fileList);
    const folderId = activeFolderId ? Number(activeFolderId) : null;
    setIsUploading(true);
    setUploadError('');
    const progress = (file: File, index: number, total: number, pct: number) => {
      setUploadStatus(`กำลังอัปโหลด (${index + 1}/${total}) ${file.webkitRelativePath || file.name} — ${pct}%`);
    };
    try {
      let uploaded = 0;
      const errors: string[] = [];
      if (directory) {
        const result = await uploadFolderFiles(arr, progress, folderId);
        uploaded = result.uploaded;
        errors.push(...result.errors);
      } else {
        for (let index = 0; index < arr.length; index++) {
          const file = arr[index];
          progress(file, index, arr.length, 0);
          try {
            await uploadFileChunked(file, (pct) => progress(file, index, arr.length, pct), folderId);
            uploaded++;
          } catch (error) {
            errors.push(`${file.name}: ${(error as Error).message}`);
          }
        }
      }
      setUploadStatus(`อัปโหลดสำเร็จ ${uploaded}/${arr.length} ไฟล์`);
      if (errors.length) setUploadError(`ไม่สำเร็จ ${errors.length} ไฟล์: ${errors.slice(0, 5).join(' • ')}`);
    } catch (error) {
      setUploadStatus('');
      setUploadError((error as Error).message);
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (folderInputRef.current) folderInputRef.current.value = '';
      await Promise.all([refreshMe(), loadFiles()]);
    }
  };

  const handleDelete = async (item: FileItem) => {
    if (!window.confirm(`ต้องการลบ "${item.name}" ถาวรหรือไม่?`)) return;
    await apiFetch(`/api/files/${item.id}`, { method: 'DELETE' });
    if (previewItem?.id === item.id) setPreviewItem(null);
    await Promise.all([refreshMe(), loadFiles()]);
  };

  const handleLogout = () => {
    setActiveFolderId('');
    setFolders([]);
    setToken(null);
    setMe(null);
    setBootState('login');
  };

  const onAuthSuccess = async (_user: User) => {
    await refreshMe();
    setBootState('ready');
  };

  if (bootState === 'loading') {
    return (
      <div className="center-page">
        <div className="auth-sheet" style={{ textAlign: 'center' }}>
          <img src="/art/mascot-cloud.jpg" alt="XenDrive" className="mascot-sticker" />
          <div style={{ fontWeight: 700, marginTop: 12 }}>กำลังค้นหาเครื่อง XenDrive Server...</div>
          <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 4 }}>
            เชื่อมต่ออัตโนมัติผ่านระบบ Discovery
          </div>
        </div>
      </div>
    );
  }

  if (bootState === 'offline') {
    return (
      <div className="center-page">
        <div className="auth-sheet" style={{ textAlign: 'center' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button className="btn btn-sm" onClick={toggleTheme}>
              {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
              {theme === 'light' ? 'โหมดมืด' : 'โหมดสว่าง'}
            </button>
          </div>
          <div className="sheet-sticker-row">
            <img
              src={theme === 'light' ? '/art/mascot-day-rainbow.jpg' : '/art/mascot-cloud.jpg'}
              alt="XenDrive"
              className="mascot-sticker"
            />
            {theme === 'light' && (
              <img src="/art/mascot-day-kitty.jpg" alt="XenDrive Kitty" className="mascot-sticker" />
            )}
          </div>
          <h2 style={{ margin: '12px 0 6px', fontSize: 18 }}>ยังไม่พบเครื่องเซิร์ฟเวอร์ที่ออนไลน์</h2>
          <p style={{ color: 'var(--ink-muted)', fontSize: 13, margin: '0 0 16px' }}>
            กรุณาดับเบิลคลิกไฟล์ <code>install-and-run.bat</code> บนคอมพิวเตอร์ที่ติดตั้ง XenDrive Server
            ระบบจะเชื่อมต่อให้อัตโนมัติทันที
          </p>
          <button
            className="btn btn-sky"
            style={{ width: '100%', marginBottom: 14 }}
            onClick={() => {
              clearManualServerOverride();
              boot();
            }}
          >
            <RefreshCw size={15} /> ค้นหาเซิร์ฟเวอร์อีกครั้ง
          </button>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="input"
              value={manualUrl}
              onChange={(e) => setManualUrl(e.target.value)}
              placeholder="หรือกรอก URL เซิร์ฟเวอร์เอง (https://...)"
            />
            <button
              className="btn btn-mint"
              onClick={() => {
                if (manualUrl.trim()) {
                  setServerUrl(manualUrl);
                  boot();
                }
              }}
            >
              เชื่อมต่อ
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (bootState === 'setup') {
    return <SetupWizard theme={theme} onToggleTheme={toggleTheme} onComplete={onAuthSuccess} />;
  }

  const handleSwitchNode = (nodeId: string) => {
    if (isUploading) return;
    setActiveFolderId('');
    setFolders([]);
    setUploadStatus('');
    setUploadError('');
    selectNode(nodeId);
    setMe(null);
    boot();
  };

  if (bootState === 'login' || !me) {
    return (
      <LoginView
        theme={theme}
        onToggleTheme={toggleTheme}
        nodeInfo={nodeInfo}
        nodes={nodes}
        onSelectNode={handleSwitchNode}
        onLogin={onAuthSuccess}
        onServerChange={boot}
      />
    );
  }

  const quotaPct =
    me.user.quota_bytes && me.user.quota_bytes > 0
      ? Math.min(100, Math.round((me.usage_bytes / me.user.quota_bytes) * 100))
      : 0;

  const pageTitle =
    tab === 'sync' ? 'ซิงค์อัตโนมัติ (Wi-Fi & iPhone)' : 'จัดการระบบและบัญชีผู้ใช้';

  return (
    <div className="app-shell">
      {/* Desktop Sidebar */}
      <aside className="sidebar">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 4px' }}>
          <div className="brand">
            <img
              src={theme === 'light' ? '/art/mascot-day-rainbow.jpg' : '/art/mascot-cloud.jpg'}
              alt="XenDrive"
              className="mascot-mini"
            />
            <span>XenDrive</span>
          </div>
          <button
            className="btn btn-sm"
            onClick={toggleTheme}
            title={theme === 'light' ? 'สลับเป็นโหมดมืด' : 'สลับเป็นโหมดสว่าง'}
          >
            {theme === 'light' ? <Moon size={14} color="#8b5cf6" /> : <Sun size={14} color="#fbbf24" />}
          </button>
        </div>

        {nodes.length > 1 ? (
          <select
            className="select"
            style={{ height: 30, fontSize: 12 }}
            value={nodeInfo?.node_id || ''}
            onChange={(e) => handleSwitchNode(e.target.value)}
            title="เลือกเครื่องเซิร์ฟเวอร์"
            disabled={isUploading}
          >
            {nodes.map((n) => (
              <option key={n.node_id || n.hostname} value={n.node_id || ''}>
                {n.online ? '● ' : '○ '}
                {n.hostname || n.node_id}
              </option>
            ))}
          </select>
        ) : (
          <div className="node-pill">
            <span className="status-dot status-ok" style={{ marginRight: 0 }} />
            <span>{nodeInfo?.hostname || 'Local Server'}</span>
          </div>
        )}

        <button
          className="btn btn-sky"
          onClick={() => fileInputRef.current?.click()}
          disabled={isUploading}
          style={{ width: '100%' }}
        >
          <Upload size={15} /> อัปโหลดไฟล์
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => handleUploadFiles(e.target.files)}
        />
        <button className="btn btn-mint" disabled={isUploading} onClick={() => folderInputRef.current?.click()}>
          <FolderUp size={15} /> อัปโหลดโฟลเดอร์
        </button>
        <input
          ref={folderInputRef}
          type="file"
          {...{ webkitdirectory: '' }}
          multiple
          hidden
          onChange={(e) => handleUploadFiles(e.target.files, true)}
        />

        <nav className="nav-list">
          <button className={`nav-item ${tab === 'all' ? 'active' : ''}`} onClick={() => setTab('all')}>
            <span className="nav-left">
              <span className="nav-icon-pill" style={{ background: 'var(--sky)' }}><Layers size={13} /></span>
              ทั้งหมด
            </span>
            <span className="nav-count">{me.counts.all}</span>
          </button>
          <button className={`nav-item ${tab === 'photo' ? 'active' : ''}`} onClick={() => setTab('photo')}>
            <span className="nav-left">
              <span className="nav-icon-pill" style={{ background: 'var(--coral)' }}><ImageIcon size={13} /></span>
              รูปภาพ
            </span>
            <span className="nav-count">{me.counts.photo}</span>
          </button>
          <button className={`nav-item ${tab === 'video' ? 'active' : ''}`} onClick={() => setTab('video')}>
            <span className="nav-left">
              <span className="nav-icon-pill" style={{ background: 'var(--violet)' }}><Film size={13} /></span>
              วิดีโอ
            </span>
            <span className="nav-count">{me.counts.video}</span>
          </button>
          <button className={`nav-item ${tab === 'file' ? 'active' : ''}`} onClick={() => setTab('file')}>
            <span className="nav-left">
              <span className="nav-icon-pill" style={{ background: 'var(--mint)' }}><FileText size={13} /></span>
              ไฟล์เอกสาร
            </span>
            <span className="nav-count">{me.counts.file}</span>
          </button>

          <div className="nav-divider" />

          <button className="nav-item" onClick={() => setShowExport(true)}>
            <span className="nav-left">
              <span className="nav-icon-pill" style={{ background: 'var(--amber)' }}><Download size={13} /></span>
              ดาวน์โหลด ZIP
            </span>
          </button>
          <button className={`nav-item ${tab === 'sync' ? 'active' : ''}`} onClick={() => setTab('sync')}>
            <span className="nav-left">
              <span className="nav-icon-pill" style={{ background: 'var(--sky)' }}><Wifi size={13} /></span>
              Wi-Fi ซิงค์ & iPhone
            </span>
          </button>
          {me.user.role === 'admin' && (
            <button className={`nav-item ${tab === 'admin' ? 'active' : ''}`} onClick={() => setTab('admin')}>
              <span className="nav-left">
                <span className="nav-icon-pill" style={{ background: 'var(--violet)' }}><Shield size={13} /></span>
                ผู้ดูแลระบบ
              </span>
            </button>
          )}
        </nav>

        <div className="quota-peek-wrap">
          <img
            src={theme === 'light' ? '/art/mascot-day-kitty.jpg' : '/art/mascot-buddy.jpg'}
            alt=""
            aria-hidden="true"
            className="quota-peek-mascot"
          />
          <div className="quota-box" style={{ marginTop: 0 }}>
            <div style={{ fontWeight: 700, color: 'var(--ink)' }}>{me.user.display_name}</div>
            <div className="num" style={{ color: 'var(--ink-muted)', marginTop: 2 }}>
              {formatBytes(me.usage_bytes)} / {formatBytes(me.user.quota_bytes)}
            </div>
            {me.user.quota_bytes && (
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{
                    width: `${quotaPct}%`,
                    background: quotaPct >= 90 ? 'var(--coral)' : 'var(--sky)',
                  }}
                />
              </div>
            )}
            <button
              className="btn btn-sm"
              style={{ width: '100%', marginTop: 8 }}
              onClick={handleLogout}
              disabled={isUploading}
            >
              <LogOut size={13} /> ออกจากระบบ
            </button>
          </div>
        </div>
      </aside>

      {/* Main Workspace */}
      <main className="main-area">
        <header className="topbar">
          {tab === 'sync' || tab === 'admin' ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
              <h1 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>{pageTitle}</h1>
              <button className="btn btn-sm" onClick={toggleTheme}>
                {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
                {theme === 'light' ? 'โหมดมืด' : 'โหมดสว่าง'}
              </button>
            </div>
          ) : (
            <>
              <div className="search-wrap">
                <Search size={14} className="search-icon" />
                <input
                  className="input"
                  placeholder="ค้นหาชื่อไฟล์..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && loadFiles()}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input
                  type="date"
                  className="input num"
                  style={{ width: 136 }}
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                />
                <span style={{ color: 'var(--ink-muted)', fontSize: 12 }}>ถึง</span>
                <input
                  type="date"
                  className="input num"
                  style={{ width: 136 }}
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                />
              </div>

              <select
                className="select"
                style={{ width: 165 }}
                value={sort}
                onChange={(e) => setSort(e.target.value as typeof sort)}
              >
                <option value="created_desc">วันสร้างล่าสุด</option>
                <option value="created_asc">วันสร้างเก่าสุด</option>
                <option value="name_asc">ชื่อไฟล์ (ก-ฮ)</option>
                <option value="size_desc">ขนาดใหญ่สุด</option>
              </select>

              <div className="segmented">
                <button
                  type="button"
                  className={viewMode === 'grid' ? 'active' : ''}
                  onClick={() => setViewMode('grid')}
                >
                  <LayoutGrid size={14} />
                </button>
                <button
                  type="button"
                  className={viewMode === 'list' ? 'active' : ''}
                  onClick={() => setViewMode('list')}
                >
                  <List size={14} />
                </button>
              </div>

              <button className="btn btn-amber" onClick={() => setShowExport(true)}>
                <Download size={14} /> โหลด ZIP
              </button>
              <button className="btn btn-coral" disabled={isUploading} onClick={() => fileInputRef.current?.click()}>
                <Upload size={14} /> อัปโหลด
              </button>
              <button className="btn btn-sm" onClick={toggleTheme} title="สลับโหมดสี">
                {theme === 'light' ? <Moon size={14} /> : <Sun size={14} />}
              </button>
            </>
          )}
        </header>

        <div className="content-wrap">
          {uploadStatus && <div className="alert alert-ok">{uploadStatus}</div>}
          {uploadError && <div className="alert alert-err" role="alert">{uploadError}</div>}

          {tab !== 'sync' && tab !== 'admin' && (
            <div className="panel" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, padding: 12, marginBottom: 16 }}>
              <select
                className="select"
                aria-label="กรองตามโฟลเดอร์"
                style={{ flex: 1, minWidth: 160 }}
                value={activeFolderId}
                disabled={isUploading}
                onChange={(e) => setActiveFolderId(e.target.value)}
              >
                <option value="">ทุกโฟลเดอร์</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>{folderPath(folder, folders)}</option>
                ))}
              </select>
              <button className="btn btn-sky" disabled={isUploading} onClick={() => setFolderAction('create')}>
                <FolderPlus size={15} /> สร้างโฟลเดอร์
              </button>
              <button className="btn btn-mint" disabled={isUploading} onClick={() => folderInputRef.current?.click()}>
                <FolderUp size={15} /> อัปโหลดโฟลเดอร์
              </button>
              {(childFolders.length > 0 || currentFolder) && <nav aria-label="โฟลเดอร์" className="folder-controls folder-row">
                {currentFolder && <button className="btn btn-sm" disabled={isUploading} onClick={() => setActiveFolderId(String(currentFolder.parent_id ?? ''))}>↑ ย้อนขึ้น</button>}
                {childFolders.map(f => <button key={f.id} className="btn btn-sm" disabled={isUploading} onClick={() => setActiveFolderId(String(f.id))}>
                  <Folder size={15} />{f.name}
                </button>)}
              </nav>}
              {files.length > 0 && !loadingFiles && <div className="folder-controls folder-row">
                <label><input type="checkbox" checked={selectedFiles.length === files.length}
                  ref={el => { if (el) el.indeterminate = selectedFiles.length > 0 && selectedFiles.length < files.length; }}
                  onChange={e => setSelection(e.target.checked ? files.map(f => f.id) : [])} /> เลือกทั้งหมดที่แสดง</label>
                {selectedFiles.length > 0 && <button className="btn btn-mint btn-sm" onClick={() => setFolderAction(selectedFiles)}>
                  <FolderInput size={15} /> ย้าย {selectedFiles.length} ไฟล์
                </button>}
              </div>}
              {folderNotice && <div role="status" className="folder-row">{folderNotice}</div>}
            </div>
          )}

          {tab !== 'sync' && tab !== 'admin' && (
            <div className="welcome-banner">
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <img
                  src={theme === 'light' ? '/art/mascot-day-rainbow.jpg' : '/art/mascot-cloud.jpg'}
                  alt="XenDrive Mascot"
                  className="banner-mascot"
                />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15 }}>
                    สวัสดี {me.user.display_name}!
                  </div>
                  <div className="num" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                    มีไฟล์ทั้งหมด {me.counts.all} รายการ • ใช้พื้นที่แล้ว {formatBytes(me.usage_bytes)}
                  </div>
                </div>
              </div>
              <img
                src={theme === 'light' ? '/art/mascot-day-kitty.jpg' : '/art/mascot-buddy.jpg'}
                alt=""
                aria-hidden="true"
                className="banner-mascot"
                style={{ width: 46, height: 46, borderRadius: '50%' }}
              />
            </div>
          )}

          {tab === 'sync' ? (
            <SyncGuideView />
          ) : tab === 'admin' && me.user.role === 'admin' ? (
            <AdminView />
          ) : loadingFiles ? (
            <div style={{ color: 'var(--ink-muted)', padding: 40, textAlign: 'center' }}>
              กำลังโหลดรายการไฟล์...
            </div>
          ) : files.length === 0 ? (
            <div className="panel" style={{ textAlign: 'center', padding: 44 }}>
              <div className="sheet-sticker-row">
                <img
                  src={theme === 'light' ? '/art/mascot-day-rainbow.jpg' : '/art/mascot-cloud.jpg'}
                  alt="XenDrive"
                  className="mascot-sticker"
                />
                {theme === 'light' && (
                  <img src="/art/mascot-day-kitty.jpg" alt="XenDrive Kitty" className="mascot-sticker" />
                )}
              </div>
              <div style={{ fontWeight: 700, fontSize: 16, marginTop: 12 }}>ยังไม่มีไฟล์ในหมวดนี้เลย!</div>
              <div style={{ color: 'var(--ink-muted)', fontSize: 13, margin: '4px 0 16px' }}>
                กดอัปโหลดไฟล์จากเครื่อง หรือเปิด Wi-Fi ซิงค์เพื่อสำรองรูปจากมือถืออัตโนมัติ
              </div>
              <button className="btn btn-sky" onClick={() => fileInputRef.current?.click()}>
                <Upload size={14} /> เลือกไฟล์เพื่ออัปโหลด
              </button>
            </div>
          ) : viewMode === 'list' ? (
            <div className="panel">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th aria-label="เลือกไฟล์"></th><th>ชื่อไฟล์</th>
                      <th>ประเภท</th>
                      <th>วัน-เวลาสร้างจริง</th>
                      <th style={{ textAlign: 'right' }}>ขนาด</th>
                      <th style={{ textAlign: 'right' }}>จัดการ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {files.map((item) => (
                      <tr key={item.id}>
                        <td>{fileCheck(item)}</td>
                        <td>
                          <button
                            type="button"
                            className="btn-ghost"
                            style={{ border: 'none', padding: 0, cursor: 'pointer', fontWeight: 600 }}
                            onClick={() => setPreviewItem(item)}
                          >
                            {item.name}
                          </button>
                        </td>
                        <td>
                          <span
                            className={`cat-tag ${
                              item.category === 'photo'
                                ? 'cat-photo'
                                : item.category === 'video'
                                ? 'cat-video'
                                : 'cat-file'
                            }`}
                            style={{ position: 'static' }}
                          >
                            {item.category === 'photo' ? 'รูป' : item.category === 'video' ? 'วิดีโอ' : 'ไฟล์'}
                          </span>
                        </td>
                        <td className="num" style={{ color: 'var(--ink-secondary)' }}>
                          {formatDateTime(item.created_ts)}
                        </td>
                        <td className="num" style={{ textAlign: 'right' }}>
                          {formatBytes(item.size_bytes)}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            <a
                              className="btn btn-mint btn-sm"
                              style={{ textDecoration: 'none' }}
                              href={fileContentUrl(item.id, true)}
                              download={item.name}
                            >
                              <Download size={12} /> โหลด
                            </a>
                            <button className="btn btn-danger btn-sm" onClick={() => handleDelete(item)}>
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            groupedFiles.map((group) => (
              <section key={group.key} className="date-group">
                <h3 className="date-heading">
                  <span>{group.label}</span>
                  <span className="num" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                    {group.items.length} รายการ
                  </span>
                </h3>
                <div className="media-grid">
                  {group.items.map((item) => (
                    <div key={item.id} className="file-card">
                      <label className="file-select">{fileCheck(item)}</label>
                      <div className="file-thumb" onClick={() => setPreviewItem(item)}>
                        {item.category === 'photo' ? (
                          <img src={fileContentUrl(item.id)} alt={item.name} loading="lazy" />
                        ) : item.category === 'video' ? (
                          <video src={fileContentUrl(item.id)} muted preload="metadata" />
                        ) : (
                          <FileText size={36} color="var(--mint)" />
                        )}
                        <span
                          className={`cat-tag ${
                            item.category === 'photo'
                              ? 'cat-photo'
                              : item.category === 'video'
                              ? 'cat-video'
                              : 'cat-file'
                          }`}
                        >
                          {item.category === 'photo' ? 'รูป' : item.category === 'video' ? 'วิดีโอ' : 'ไฟล์'}
                        </span>
                      </div>
                      <div className="file-meta">
                        <div className="file-name" title={item.name}>{item.name}</div>
                        <div className="file-sub">{formatDateTime(item.created_ts)}</div>
                        <div className="file-sub">{formatBytes(item.size_bytes)}</div>
                      </div>
                      <div className="file-actions">
                        <a
                          className="btn btn-sky btn-sm"
                          style={{ textDecoration: 'none', flex: 1 }}
                          href={fileContentUrl(item.id, true)}
                          download={item.name}
                        >
                          <Download size={12} /> โหลด
                        </a>
                        <button className="btn btn-danger btn-sm" onClick={() => handleDelete(item)}>
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))
          )}
        </div>
      </main>

      {/* Mobile Bottom Nav */}
      <nav className="mobile-nav">
        <button className={tab === 'all' ? 'active' : ''} onClick={() => setTab('all')}>
          <Layers size={18} /> ทั้งหมด
        </button>
        <button className={tab === 'photo' ? 'active' : ''} onClick={() => setTab('photo')}>
          <ImageIcon size={18} /> รูป
        </button>
        <button className={tab === 'video' ? 'active' : ''} onClick={() => setTab('video')}>
          <Film size={18} /> วิดีโอ
        </button>
        <button className={tab === 'file' ? 'active' : ''} onClick={() => setTab('file')}>
          <FileText size={18} /> ไฟล์
        </button>
        <button className={tab === 'sync' ? 'active' : ''} onClick={() => setTab('sync')}>
          <Wifi size={18} /> ซิงค์
        </button>
        {me.user.role === 'admin' && (
          <button className={tab === 'admin' ? 'active' : ''} onClick={() => setTab('admin')}>
            <Shield size={18} /> แอดมิน
          </button>
        )}
      </nav>

      {showExport && <ExportModal onClose={() => setShowExport(false)} />}
      {folderAction && <FolderDialog files={folderAction === 'create' ? null : folderAction} folders={folders}
        parentId={currentFolder?.id ?? null} onClose={() => setFolderAction(null)}
        onCreated={folder => {
          setFolders(items => [...items.filter(f => f.id !== folder.id), folder]);
          setFolderAction(null);
          setFolderNotice('สร้างโฟลเดอร์ ' + folder.name + ' แล้ว');
        }}
        onMoved={(ids, destination, failed) => {
          setFiles(items => items.map(f => ids.includes(f.id) ? { ...f, folder_id: destination } : f)
            .filter(f => !activeFolderId || String(f.folder_id) === activeFolderId));
          setFolderAction(null);
          setSelection(failed);
          setFolderNotice(`ย้ายแล้ว ${ids.length} ไฟล์` + (failed.length ? ` · ย้ายไม่สำเร็จ ${failed.length} ไฟล์ เลือกไว้ให้ลองอีกครั้ง` : ''));
        }} />}

      <img
        className="corner-mascot"
        src={theme === 'light' ? '/art/mascot-day-rainbow.jpg' : '/art/mascot-cloud.jpg'}
        alt=""
        aria-hidden="true"
      />

      {previewItem && (
        <div className="modal-backdrop" onClick={() => setPreviewItem(null)}>
          <div className="lightbox-box" onClick={(e) => e.stopPropagation()}>
            <div className="panel-header">
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {previewItem.name}
                </div>
                <div className="num" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  สร้างเมื่อ {formatDateTime(previewItem.created_ts)} • {formatBytes(previewItem.size_bytes)}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <a
                  className="btn btn-sky btn-sm"
                  style={{ textDecoration: 'none' }}
                  href={fileContentUrl(previewItem.id, true)}
                  download={previewItem.name}
                >
                  <Download size={13} /> ดาวน์โหลด
                </a>
                <button className="btn btn-sm" onClick={() => setPreviewItem(null)}>
                  <X size={14} />
                </button>
              </div>
            </div>

            {previewItem.category === 'photo' ? (
              <img className="lightbox-media" src={fileContentUrl(previewItem.id)} alt={previewItem.name} />
            ) : previewItem.category === 'video' ? (
              <video className="lightbox-media" src={fileContentUrl(previewItem.id)} controls autoPlay />
            ) : (
              <div style={{ padding: 48, textAlign: 'center', color: 'var(--ink-muted)' }}>
                <FileText size={44} style={{ marginBottom: 10 }} />
                <div>ไฟล์ประเภท <code>{previewItem.mime_type}</code> — กดปุ่มดาวน์โหลดเพื่อเปิดในเครื่อง</div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
