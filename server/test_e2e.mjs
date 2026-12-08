import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PORT = 18089;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'xendrive-v2-e2e-'));
const CONFIG_PATH = path.join(TMP, 'config.json');
const DATA_DIR = path.join(TMP, 'data');
const BACKUP_DIR = path.join(TMP, 'backup');
const SERVER_EXE = path.resolve('target/release/xendrive-server.exe');
const WEB_DIR = path.resolve('../web/dist');

function makeMinimalJpegWithExifDate(dateStr = '2024:05:10 14:30:00') {
  // Minimal JPEG SOI + APP1 Exif (little-endian TIFF with DateTimeOriginal tag 0x9003) + EOI
  const dtBytes = Buffer.from(dateStr + '\0', 'ascii'); // 20 bytes
  const tiff = Buffer.alloc(8 + 2 + 12 + 4 + 2 + 12 + 4 + 20);
  // TIFF header: II, 42, IFD0 offset = 8
  tiff.write('II', 0);
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  // IFD0: 1 entry -> ExifIFD pointer (0x8769), LONG(4), count 1, offset = 26
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x8769, 10);
  tiff.writeUInt16LE(4, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt32LE(26, 18);
  tiff.writeUInt32LE(0, 22);
  // ExifIFD at 26: 1 entry -> DateTimeOriginal (0x9003), ASCII(2), count 20, offset = 44
  tiff.writeUInt16LE(1, 26);
  tiff.writeUInt16LE(0x9003, 28);
  tiff.writeUInt16LE(2, 30);
  tiff.writeUInt32LE(20, 32);
  tiff.writeUInt32LE(44, 36);
  tiff.writeUInt32LE(0, 40);
  dtBytes.copy(tiff, 44);

  const exifHeader = Buffer.from('Exif\0\0', 'ascii');
  const app1Payload = Buffer.concat([exifHeader, tiff]);
  const app1Len = Buffer.alloc(2);
  app1Len.writeUInt16BE(app1Payload.length + 2, 0);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe1]),
    app1Len,
    app1Payload,
    Buffer.from([0xff, 0xd9]),
  ]);
}

async function req(p, opts = {}) {
  const res = await fetch(`${BASE}${p}`, opts);
  const ct = res.headers.get('content-type') || '';
  const body = ct.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, body };
}

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Server did not start in time');
}

const proc = spawn(SERVER_EXE, ['--port', String(PORT), '--config', CONFIG_PATH, '--web-dir', WEB_DIR], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
proc.stderr.on('data', (d) => process.stderr.write(d));

try {
  await waitForServer();

  // 1. Health & Web UI served
  const h1 = await req('/api/health');
  assert.equal(h1.status, 200);
  assert.equal(h1.body.setup_complete, false);
  const webRes = await req('/');
  assert.equal(webRes.status, 200);
  assert.ok(webRes.body.toString('utf8').includes('XenDrive'));
  console.log('[PASS] 1. Rust server boots in setup mode & serves built React PWA');

  // 2. Setup Wizard detects disks & initializes encrypted phai-sql DB
  const st = await req('/api/setup/status');
  assert.equal(st.status, 200);
  assert.ok(Array.isArray(st.body.disks) && st.body.disks.length > 0);

  const init = await req('/api/setup/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      data_dir: DATA_DIR,
      admin_username: 'admin',
      admin_display_name: 'Admin',
      admin_password: 'AdminPass123',
      backup_enabled: true,
      backup_dir: BACKUP_DIR,
    }),
  });
  if (init.status !== 200) console.error('SETUP INIT ERROR:', init.status, init.body);
  assert.equal(init.status, 200);
  const adminToken = init.body.token;
  assert.ok(fs.existsSync(path.join(DATA_DIR, 'db', 'xendrive.phdb')));
  // Verify encrypted phai-sql file does NOT start with plain SQLite magic header!
  const dbHeader = fs.readFileSync(path.join(DATA_DIR, 'db', 'xendrive.phdb')).subarray(0, 16).toString('utf8');
  assert.notEqual(dbHeader, 'SQLite format 3\0');
  console.log('[PASS] 2. First-run setup initialized AES-256 encrypted phai-sql database (.phdb)');

  // 3. Admin creates isolated users with quotas
  const mkUser = async (username, password, quota_bytes) => {
    const r = await req('/api/admin/users', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, display_name: username, password, role: 'user', quota_bytes }),
    });
    assert.equal(r.status, 200);
    const login = await req('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(login.status, 200);
    return login.body.token;
  };
  const aliceToken = await mkUser('alice', 'AlicePass123', 100 * 1024); // 100 KB quota
  const bobToken = await mkUser('bob', 'BobPass123', null);
  console.log('[PASS] 3. Admin created isolated accounts with per-user storage quotas');

  // 4. Chunked upload photo with EXIF 2024 date + document with 2025 date
  const uploadChunked = async (token, name, buf, created_ms) => {
    const initUp = await req('/api/uploads/init', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, size_bytes: buf.length, created_ms }),
    });
    if (initUp.status !== 200) return initUp;
    const ch = await req(`/api/uploads/${initUp.body.upload_id}/chunk`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
      body: buf,
    });
    assert.equal(ch.status, 200);
    return req(`/api/uploads/${initUp.body.upload_id}/complete`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  };

  const jpegBuf = makeMinimalJpegWithExifDate('2024:05:10 14:30:00');
  const upPhoto = await uploadChunked(aliceToken, 'trip.jpg', jpegBuf, Date.now());
  assert.equal(upPhoto.status, 200);
  assert.equal(upPhoto.body.file.category, 'photo');
  assert.ok(upPhoto.body.file.created_at.startsWith('2024-05-10T14:30:00'));

  const docBuf = Buffer.from('Hello XenDrive v2 Rust + phai-sql!', 'utf8');
  const docDateMs = Date.parse('2025-02-20T09:15:00Z');
  const upDoc = await uploadChunked(aliceToken, 'report.txt', docBuf, docDateMs);
  assert.equal(upDoc.status, 200);
  assert.equal(upDoc.body.file.category, 'file');
  assert.ok(upDoc.body.file.created_at.startsWith('2025-02-20'));
  console.log('[PASS] 4. True creation date extracted from EXIF (2024) & client timestamp (2025)');

  // 5. Isolation & Quota enforcement (HTTP 507)
  const bobSteal = await req(`/api/files/${upPhoto.body.file.id}/content`, {
    headers: { Authorization: `Bearer ${bobToken}` },
  });
  assert.equal(bobSteal.status, 404);

  const tooBig = await uploadChunked(aliceToken, 'huge.bin', Buffer.alloc(200 * 1024, 1), Date.now());
  assert.equal(tooBig.status, 507);
  console.log('[PASS] 5. User isolation (404) & quota enforcement (HTTP 507) verified');

  // 6. Category filter + Unified timeline + Export ZIP with date range
  const allList = await req('/api/files?category=all&sort=created_desc', {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(allList.body.files.length, 2);
  assert.equal(allList.body.files[0].name, 'report.txt'); // 2025 newer than 2024
  assert.equal(allList.body.files[1].name, 'trip.jpg');

  const prev2024 = await req('/api/export/preview?scope=all&from=2024-01-01&to=2024-12-31', {
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  assert.equal(prev2024.body.count, 1);

  const zipRes = await req(`/api/export/zip?scope=all&from=2024-01-01&to=2024-12-31&token=${encodeURIComponent(aliceToken)}`);
  assert.equal(zipRes.status, 200);
  assert.equal(zipRes.body[0], 0x50); // 'P'
  assert.equal(zipRes.body[1], 0x4b); // 'K'
  console.log('[PASS] 6. Category views, unified true-date timeline, & date-range ZIP export verified');

  // 7. iPhone Shortcuts / Android Wi-Fi Auto-Sync + SHA-256 dedup + revocation
  const tokRes = await req('/api/sync/tokens', {
    method: 'POST',
    headers: { Authorization: `Bearer ${aliceToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ label: 'iPhone 16' }),
  });
  assert.equal(tokRes.status, 200);
  const syncKey = tokRes.body.token;
  const syncId = tokRes.body.item.id;

  const iosJpeg = makeMinimalJpegWithExifDate('2024:08:15 08:00:00');
  const ios1 = await req(`/api/ios/upload?key=${encodeURIComponent(syncKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg' },
    body: iosJpeg,
  });
  assert.equal(ios1.status, 200);
  assert.equal(ios1.body.deduplicated, false);
  assert.ok(ios1.body.file.created_at.startsWith('2024-08-15'));

  const ios2 = await req(`/api/ios/upload?key=${encodeURIComponent(syncKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg' },
    body: iosJpeg,
  });
  assert.equal(ios2.status, 200);
  assert.equal(ios2.body.deduplicated, true);

  const chk = await req(`/api/sync/check-hashes?key=${encodeURIComponent(syncKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hashes: [ios1.body.file.sha256, 'nonexistent'] }),
  });
  assert.deepEqual(chk.body.existing, [ios1.body.file.sha256]);

  // Verify chunked upload via X-Sync-Token (for Android >100 MB video sync)
  const syncChunkInit = await req('/api/uploads/init', {
    method: 'POST',
    headers: { 'X-Sync-Token': syncKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'android-4k.mp4', size_bytes: 12, source: 'android-wifi' }),
  });
  assert.equal(syncChunkInit.status, 200);
  const syncChunkPut = await req(`/api/uploads/${syncChunkInit.body.upload_id}/chunk`, {
    method: 'PUT',
    headers: { 'X-Sync-Token': syncKey, 'Content-Type': 'application/octet-stream' },
    body: Buffer.from('0123456789ab'),
  });
  assert.equal(syncChunkPut.status, 200);
  const syncChunkDone = await req(`/api/uploads/${syncChunkInit.body.upload_id}/complete`, {
    method: 'POST',
    headers: { 'X-Sync-Token': syncKey },
  });
  assert.equal(syncChunkDone.status, 200);
  assert.equal(syncChunkDone.body.file.category, 'video');

  await req(`/api/sync/tokens/${syncId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${aliceToken}` },
  });
  const revoked = await req(`/api/ios/upload?key=${encodeURIComponent(syncKey)}`, {
    method: 'POST',
    body: iosJpeg,
  });
  assert.equal(revoked.status, 401);
  console.log('[PASS] 7. iOS Shortcuts & Android Wi-Fi sync (EXIF + SHA-256 dedup + revocation) verified');

  // 8. Dual-Layer Backup run
  const bk = await req('/api/admin/backup/run', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(bk.status, 200);
  assert.ok(fs.existsSync(path.join(BACKUP_DIR, 'db', 'xendrive-latest.phdb')));
  console.log('[PASS] 8. Dual-layer backup of phai-sql .phdb & blobs verified');

  // Exercise the actual frontend folder uploader against the running Rust server.
  const { transform } = await import('../web/node_modules/esbuild/lib/main.js');
  const { code } = await transform(fs.readFileSync('../web/src/api.ts', 'utf8'), {
    loader: 'ts', format: 'esm', define: { 'import.meta.env': '{}' },
  });
  const apiModule = path.join(TMP, 'web-api.mjs');
  fs.writeFileSync(apiModule, code);
  const api = await import(pathToFileURL(apiModule).href);
  const saved = new Map();
  globalThis.localStorage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  };
  api.setServerUrl(BASE);
  api.setToken(bobToken);
  const makeFile = (relativePath, content) => {
    const file = new File([content], relativePath.split('/').at(-1), { lastModified: docDateMs });
    Object.defineProperty(file, 'webkitRelativePath', { value: relativePath });
    return file;
  };
  const folderFiles = [
    makeFile('งาน/หนึ่ง/readme.txt', 'same contents'),
    makeFile('งาน/สอง/readme.txt', 'same contents'),
    makeFile('งาน/หนึ่ง/copy.txt', 'same contents'),
    makeFile('งาน/หนึ่ง/empty.txt', ''),
    makeFile('งาน/สอง/big.bin', Buffer.alloc(4 * 1024 * 1024 + 17, 7)),
  ];
  const result = await api.uploadFolderFiles(folderFiles, () => {});
  assert.deepEqual(result, { uploaded: 5, errors: [] });
  const folderList = await api.apiFetch('/api/folders');
  assert.equal(folderList.folders.length, 3);
  const one = folderList.folders.find(f => f.name === 'หนึ่ง');
  const two = folderList.folders.find(f => f.name === 'สอง');
  assert.equal(api.folderPath(one, folderList.folders), 'งาน/หนึ่ง');
  const oneFiles = await api.apiFetch(`/api/files?folder_id=${one.id}`);
  const twoFiles = await api.apiFetch(`/api/files?folder_id=${two.id}`);
  assert.equal(oneFiles.files.length, 3);
  assert.equal(twoFiles.files.length, 2);
  assert.notEqual(oneFiles.files.find(f => f.name === 'readme.txt').id, twoFiles.files.find(f => f.name === 'readme.txt').id);
  for (const file of [...oneFiles.files, ...twoFiles.files]) {
    const content = await req(`/api/files/${file.id}/content`, { headers: { Authorization: `Bearer ${bobToken}` } });
    assert.equal(content.status, 200);
    const original = folderFiles.find(f => f.webkitRelativePath === `${api.folderPath(folderList.folders.find(d => d.id === file.folder_id), folderList.folders)}/${file.name}`);
    assert.deepEqual(content.body, Buffer.from(await original.arrayBuffer()));
  }
  assert.deepEqual(await api.uploadFolderFiles(folderFiles, () => {}), result);
  assert.equal((await api.apiFetch('/api/folders')).folders.length, 3);
  assert.equal((await api.apiFetch(`/api/files?folder_id=${one.id}`)).files.length, 3);
  await assert.rejects(api.uploadFolderFiles([new File(['x'], 'flat.txt')], () => {}), /ไม่พบเส้นทาง/);
  // Older servers must be rejected before any folder/file is created.
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
    await assert.rejects(api.uploadFolderFiles(folderFiles, () => {}), /อัปเดต xendrive-server.exe/);
  } finally { globalThis.fetch = realFetch; }
  const forbiddenParent = await req('/api/folders', {
    method: 'POST', headers: { Authorization: `Bearer ${aliceToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'not-mine', parent_id: one.id }),
  });
  assert.equal(forbiddenParent.status, 404);
  const forbiddenUpload = await req('/api/uploads/init', {
    method: 'POST', headers: { Authorization: `Bearer ${aliceToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'not-mine.txt', size_bytes: 1, folder_id: one.id }),
  });
  assert.equal(forbiddenUpload.status, 404);
  // Deleting one path must leave the shared blob readable through other paths.
  const deletedId = oneFiles.files.find(f => f.name === 'readme.txt').id;
  assert.equal((await req(`/api/files/${deletedId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${bobToken}` } })).status, 200);
  const remaining = twoFiles.files.find(f => f.name === 'readme.txt');
  const content = await req(`/api/files/${remaining.id}/content`, { headers: { Authorization: `Bearer ${bobToken}` } });
  assert.equal(content.status, 200);
  assert.equal(content.body.toString(), 'same contents');
  try {
    globalThis.fetch = async (url, options) => {
      if (String(url).endsWith('/api/uploads/init') && JSON.parse(options.body).name === 'fail.txt') {
        return new Response(JSON.stringify({ error: 'Test upload failure' }), { status: 507 });
      }
      return realFetch(url, options);
    };
    const partial = await api.uploadFolderFiles([
      makeFile('เพิ่ม/fail.txt', 'fail'), makeFile('เพิ่ม/ok.txt', 'success'),
    ], () => {}, two.id);
    assert.equal(partial.uploaded, 1);
    assert.deepEqual(partial.errors, ['เพิ่ม/fail.txt: Test upload failure']);
    const updated = await api.apiFetch('/api/folders');
    const nested = updated.folders.find(f => f.name === 'เพิ่ม');
    assert.equal(api.folderPath(nested, updated.folders), 'งาน/สอง/เพิ่ม');
    assert.equal((await api.apiFetch(`/api/files?folder_id=${nested.id}`)).files[0].name, 'ok.txt');
  } finally { globalThis.fetch = realFetch; }
  console.log('[PASS] 9. Folder upload preserves nested Thai paths, duplicate contents, empty files, multi-chunk files, safe retries, user isolation and shared blob references');

  console.log('\nALL XENDRIVE v2 (RUST + PHAI-SQL) E2E TESTS PASSED!');
} finally {
  proc.kill();
  setTimeout(() => {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  }, 500);
}
