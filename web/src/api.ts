export interface User {
  id: number;
  username: string;
  display_name: string;
  role: 'admin' | 'user';
  quota_bytes: number | null;
  created_at: string;
  usage_bytes?: number;
  file_count?: number;
}

export interface FileItem {
  id: number;
  folder_id: number | null;
  name: string;
  category: 'photo' | 'video' | 'file';
  mime_type: string;
  size_bytes: number;
  sha256: string;
  created_at: string;
  created_ts: number;
  uploaded_at: string;
  source: string;
}

export interface FolderItem {
  id: number;
  parent_id: number | null;
  name: string;
  created_at: string;
}

export function folderPath(folder: FolderItem, folders: FolderItem[]): string {
  const names = [folder.name];
  const visited = new Set([folder.id]);
  let parentId = folder.parent_id;
  while (parentId != null && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = folders.find((item) => item.id === parentId);
    if (!parent) break;
    names.unshift(parent.name);
    parentId = parent.parent_id;
  }
  return names.join('/');
}

export interface DiskInfo {
  name: string;
  mount_point: string;
  file_system: string;
  total_bytes: number;
  available_bytes: number;
  used_bytes: number;
}

export interface SyncToken {
  id: number;
  label: string;
  token_prefix: string;
  created_at: string;
  last_used_at: string | null;
}

export interface MeResponse {
  user: User;
  usage_bytes: number;
  counts: { all: number; photo: number; video: number; file: number };
}

export interface AdminOverview {
  data_dir: string;
  data_disk: DiskInfo | null;
  disks: DiskInfo[];
  lan_ip: string | null;
  port: number;
  backup_enabled: boolean;
  backup_dir: string;
  user_count: number;
  allocated_quota_bytes: number;
  file_count: number;
  total_used_bytes: number;
}

export interface ActiveNodeInfo {
  online: boolean;
  server_url: string | null;
  node_id?: string;
  hostname?: string;
  lan_ip?: string | null;
  age_seconds?: number;
  mode: 'local' | 'manual' | 'discovered' | 'offline';
}

export const DISCOVERY_URL = (import.meta.env.VITE_DISCOVERY_URL || '').replace(/\/+$/, '');

const SERVER_URL_KEY = 'xendrive_server_url';
const SELECTED_NODE_KEY = 'xendrive_selected_node';
const TOKEN_KEY = 'xendrive_jwt';

let discoveredServerUrl: string | null = null;
let availableNodes: ActiveNodeInfo[] = [];
let cachedNodeInfo: ActiveNodeInfo = {
  online: false,
  server_url: null,
  mode: 'local',
};

export function getAvailableNodes(): ActiveNodeInfo[] {
  return availableNodes;
}

export function getSelectedNodeId(): string | null {
  return localStorage.getItem(SELECTED_NODE_KEY);
}

export function selectNode(nodeId: string | null) {
  if (!nodeId) localStorage.removeItem(SELECTED_NODE_KEY);
  else localStorage.setItem(SELECTED_NODE_KEY, nodeId);
  localStorage.removeItem(SERVER_URL_KEY);
  localStorage.removeItem(TOKEN_KEY);
}

export function getPermanentSyncBaseUrl(): string {
  return DISCOVERY_URL || getEffectiveServerUrl();
}

export function getPermanentSyncUploadUrl(token: string, pinNodeId?: string | null): string {
  if (DISCOVERY_URL) {
    const base = `${DISCOVERY_URL}/sync/upload?key=${encodeURIComponent(token)}`;
    return pinNodeId ? `${base}&node=${encodeURIComponent(pinNodeId)}` : base;
  }
  return `${getEffectiveServerUrl()}/api/ios/upload?key=${encodeURIComponent(token)}`;
}

export function isLocalHostOrigin(): boolean {
  const h = window.location.hostname;
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h.startsWith('192.168.') ||
    h.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  );
}

export function getServerUrl(): string {
  const manual = localStorage.getItem(SERVER_URL_KEY);
  if (manual && manual.trim()) return manual.trim().replace(/\/+$/, '');
  if (discoveredServerUrl) return discoveredServerUrl.replace(/\/+$/, '');
  return '';
}

export function getEffectiveServerUrl(): string {
  const u = getServerUrl();
  return u || window.location.origin;
}

export function getActiveNodeInfo(): ActiveNodeInfo {
  return cachedNodeInfo;
}

export function setServerUrl(url: string) {
  const clean = url.trim().replace(/\/+$/, '');
  if (!clean) localStorage.removeItem(SERVER_URL_KEY);
  else localStorage.setItem(SERVER_URL_KEY, clean);
}

export function clearManualServerOverride() {
  localStorage.removeItem(SERVER_URL_KEY);
}

export async function discoverActiveServer(): Promise<ActiveNodeInfo> {
  // 1. Check ?server=https://... or ?node=<id> query params
  const urlObj = new URL(window.location.href);
  const qpServer = urlObj.searchParams.get('server');
  const qpNode = urlObj.searchParams.get('node');
  if (qpServer && qpServer.trim()) {
    setServerUrl(qpServer);
    urlObj.searchParams.delete('server');
    window.history.replaceState({}, '', urlObj.toString());
  }
  if (qpNode && qpNode.trim()) {
    localStorage.setItem(SELECTED_NODE_KEY, qpNode.trim());
    urlObj.searchParams.delete('node');
    window.history.replaceState({}, '', urlObj.toString());
  }

  // 2. Manual override
  let manual = localStorage.getItem(SERVER_URL_KEY);
  if (manual && DISCOVERY_URL && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/?$/i.test(manual)) {
    // Older login forms saved the discovered tunnel as a permanent override.
    try {
      const health = await fetch(manual.replace(/\/$/, '') + '/api/health', {
        cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(5000),
      });
      if (!health.ok || (await health.json()).ok !== true) throw new Error('Tunnel offline');
    } catch {
      clearManualServerOverride();
      setToken(null);
      manual = null;
    }
  }
  if (manual && manual.trim()) {
    cachedNodeInfo = {
      online: true,
      server_url: manual.trim().replace(/\/+$/, ''),
      mode: 'manual',
    };
    return cachedNodeInfo;
  }

  // 3. Local or LAN direct access
  if (isLocalHostOrigin()) {
    discoveredServerUrl = null;
    availableNodes = [];
    cachedNodeInfo = {
      online: true,
      server_url: window.location.origin,
      hostname: 'Local Server',
      mode: 'local',
    };
    return cachedNodeInfo;
  }

  // 4. Remote (Vercel / Cloudflare Pages / PWA): query Multi-Server Registry
  if (DISCOVERY_URL) {
    try {
      const res = await fetch(`${DISCOVERY_URL}/nodes`, { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as {
          nodes?: Array<{
            node_id?: string;
            online?: boolean;
            server_url?: string | null;
            hostname?: string;
            lan_ip?: string | null;
            age_seconds?: number;
          }>;
        };
        const rawList = data.nodes || [];
        availableNodes = rawList
          .filter((n) => Boolean(n.server_url))
          .map((n) => ({
            node_id: n.node_id,
            online: Boolean(n.online),
            server_url: (n.server_url || '').replace(/\/+$/, ''),
            hostname: n.hostname || n.node_id || 'XenDrive PC',
            lan_ip: n.lan_ip,
            age_seconds: n.age_seconds,
            mode: (n.online ? 'discovered' : 'offline') as ActiveNodeInfo['mode'],
          }));

        const preferredId = getSelectedNodeId();
        const picked =
          (preferredId && availableNodes.find((n) => n.node_id === preferredId && n.online)) ||
          availableNodes.find((n) => n.online) ||
          null;

        if (picked && picked.server_url) {
          discoveredServerUrl = picked.server_url;
          cachedNodeInfo = picked;
          return cachedNodeInfo;
        }
      }
    } catch {
      // fall through to offline
    }
  }

  discoveredServerUrl = null;
  cachedNodeInfo = { online: false, server_url: null, mode: 'offline' };
  return cachedNodeInfo;
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (!token) localStorage.removeItem(TOKEN_KEY);
  else localStorage.setItem(TOKEN_KEY, token);
}

export function apiUrl(path: string): string {
  const base = getServerUrl();
  return `${base}${path}`;
}

export async function apiFetch<T = unknown>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const token = getToken();
  const headers = new Headers(init.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(apiUrl(path), { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export function fileContentUrl(id: number, download = false): string {
  const token = getToken() || '';
  const dl = download ? '&download=1' : '';
  return apiUrl(`/api/files/${id}/content?token=${encodeURIComponent(token)}${dl}`);
}

export function exportZipUrl(params: {
  scope: string;
  from?: string;
  to?: string;
  ids?: number[];
}): string {
  const token = getToken() || '';
  const qs = new URLSearchParams();
  qs.set('token', token);
  qs.set('scope', params.scope);
  if (params.from) qs.set('from', params.from);
  if (params.to) qs.set('to', params.to);
  if (params.ids && params.ids.length > 0) qs.set('ids', params.ids.join(','));
  return apiUrl(`/api/export/zip?${qs.toString()}`);
}

export async function uploadFileChunked(
  file: File,
  onProgress?: (pct: number) => void,
  folderId: number | null = null
): Promise<{ deduplicated: boolean; file: FileItem }> {
  const initRes = await apiFetch<{ upload_id: string; chunk_size: number }>(
    '/api/uploads/init',
    {
      method: 'POST',
      body: JSON.stringify({
        name: file.name,
        size_bytes: file.size,
        mime_type: file.type || undefined,
        created_ms: file.lastModified || Date.now(),
        source: 'web',
        folder_id: folderId,
      }),
    }
  );

  const chunkSize = initRes.chunk_size || 4 * 1024 * 1024;
  let offset = 0;
  const token = getToken() || '';

  while (offset < file.size) {
    const end = Math.min(offset + chunkSize, file.size);
    const slice = file.slice(offset, end);
    const res = await fetch(apiUrl(`/api/uploads/${initRes.upload_id}/chunk`), {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
      },
      body: slice,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error((err as { error?: string }).error || `Upload chunk failed (${res.status})`);
    }
    offset = end;
    onProgress?.(Math.round((offset / Math.max(file.size, 1)) * 100));
  }

  return apiFetch<{ deduplicated: boolean; file: FileItem }>(
    `/api/uploads/${initRes.upload_id}/complete`,
    { method: 'POST' }
  );
}

export async function uploadFolderFiles(
  files: File[],
  onProgress: (file: File, index: number, total: number, pct: number) => void,
  parentId: number | null = null
): Promise<{ uploaded: number; errors: string[] }> {
  const paths = files.map((file) => {
    const parts = (file.webkitRelativePath || '').split('/');
    if (parts.length < 2 || parts.some((part) => !part.trim() || part === '.' || part === '..')) {
      throw new Error('ไม่พบเส้นทางโฟลเดอร์ กรุณาใช้ปุ่มอัปโหลดโฟลเดอร์');
    }
    return parts.slice(0, -1);
  });
  const health = await apiFetch<{ supports_folder_upload?: boolean }>('/api/health');
  if (!health.supports_folder_upload) {
    throw new Error('กรุณาอัปเดต xendrive-server.exe บนเครื่องเก็บข้อมูลก่อนอัปโหลดโฟลเดอร์');
  }
  const { folders } = await apiFetch<{ folders: FolderItem[] }>('/api/folders');
  const key = (parent: number | null, name: string) => JSON.stringify([parent, name.trim()]);
  const cache = new Map(folders.map((folder) => [key(folder.parent_id, folder.name), folder.id]));
  const errors: string[] = [];
  let uploaded = 0;
  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    onProgress(file, index, files.length, 0);
    try {
      let folderId = parentId;
      for (const name of paths[index]) {
        const folderKey = key(folderId, name);
        let id = cache.get(folderKey);
        if (id === undefined) {
          const { folder } = await apiFetch<{ folder: FolderItem }>('/api/folders', {
            method: 'POST',
            body: JSON.stringify({ name, parent_id: folderId }),
          });
          id = folder.id;
          cache.set(folderKey, id);
        }
        folderId = id;
      }
      await uploadFileChunked(file, (pct) => onProgress(file, index, files.length, pct), folderId);
      uploaded++;
    } catch (error) {
      errors.push(`${file.webkitRelativePath}: ${(error as Error).message}`);
    }
  }
  return { uploaded, errors };
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null) return 'ไม่จำกัด';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDateHeading(tsSeconds: number): string {
  const d = new Date(tsSeconds * 1000);
  return d.toLocaleDateString('th-TH', {
    weekday: 'short',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

export function formatDateTime(tsSeconds: number): string {
  const d = new Date(tsSeconds * 1000);
  return d.toLocaleString('th-TH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function dateKey(tsSeconds: number): string {
  const d = new Date(tsSeconds * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
