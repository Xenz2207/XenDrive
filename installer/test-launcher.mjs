import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const installer = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(installer);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xendrive-launcher-'));
const socket = net.createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
fs.copyFileSync(path.join(installer, 'open-browser.ps1'), path.join(tmp, 'open-browser.ps1'));
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ port }));
// An unusable system proxy must not break a loopback readiness check.
fs.writeFileSync(path.join(tmp, 'check-with-proxy.ps1'), `
$proxy = New-Object System.Net.WebProxy('http://127.0.0.1:1')
$proxy.BypassProxyOnLocal = $false
[System.Net.WebRequest]::DefaultWebProxy = $proxy
& (Join-Path $PSScriptRoot 'open-browser.ps1') -NoBrowser
exit $LASTEXITCODE
`);
const server = spawn(path.join(root, 'server/target/release/xendrive-server.exe'), [
  '--host', '127.0.0.1', '--port', String(port),
  '--config', path.join(tmp, 'server-config.json'),
  '--web-dir', path.join(root, 'web/dist'),
], { cwd: tmp, windowsHide: true, stdio: 'ignore' });
const closed = once(server, 'close');
try {
  const { stdout } = await run('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(tmp, 'check-with-proxy.ps1'),
  ], { windowsHide: true, timeout: 100000 });
  assert.ok(stdout.includes(`[OK] Web UI ready: http://127.0.0.1:${port}`));
  const page = await fetch(`http://127.0.0.1:${port}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  const asset = html.match(/\/assets\/[^" ]+\.js/);
  assert.ok(asset, 'Built frontend must reference a JavaScript asset');
  const js = await fetch(`http://127.0.0.1:${port}${asset[0]}`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  console.log('[PASS] IPv4 readiness check bypasses a broken system proxy and honors config port; HTML and JavaScript are served.');
} finally {
  server.kill();
  await closed;
}

fs.copyFileSync(path.join(installer, 'install-and-run.bat'), path.join(tmp, 'install-and-run.bat'));
const missing = spawn('cmd.exe', ['/d', '/c', 'install-and-run.bat'], {
  cwd: tmp, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
});
let output = '';
missing.stdout.on('data', chunk => { output += chunk; });
missing.stdin.end('\n');
const [code] = await once(missing, 'close');
assert.equal(code, 1);
assert.ok(output.includes('[ERROR] Missing xendrive-server.exe'));
assert.ok(output.includes('Extract ALL files'));
console.log('[PASS] Missing EXE stops startup with extraction instructions.');
