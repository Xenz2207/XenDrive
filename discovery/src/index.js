const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, X-Cluster-Secret, X-Sync-Token, X-File-Name, X-File-Created-Ms, X-Sync-Source',
  'Access-Control-Expose-Headers': 'X-XenDrive-Node',
};

const REGISTRY_KEY = 'nodes_registry';
const probeCache = new Map();

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...extraHeaders },
  });
}

function sanitizeNodeId(raw) {
  const clean = String(raw || 'xendrive-pc')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || 'xendrive-pc';
}

function checkClusterSecret(request, env) {
  if (!env.CLUSTER_SECRET) return true;
  const provided =
    request.headers.get('X-Cluster-Secret') ||
    (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  return provided === env.CLUSTER_SECRET;
}

async function readRegistry(env) {
  const raw = await env.XENDRIVE_NODES.get(REGISTRY_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function probeOnline(serverUrl) {
  const now = Date.now();
  const cached = probeCache.get(serverUrl);
  if (cached && now - cached.checkedAt < 20_000) {
    return cached.online;
  }
  let online = false;
  try {
    const res = await fetch(`${serverUrl}/api/health`, {
      signal: AbortSignal.timeout(2500),
    });
    online = res.ok;
  } catch {
    online = false;
  }
  probeCache.set(serverUrl, { online, checkedAt: now });
  return online;
}

async function listAllNodesWithLiveProbe(env) {
  const reg = await readRegistry(env);
  const now = Date.now();
  const entries = Object.values(reg).filter((n) => n && n.server_url);

  const probed = await Promise.all(
    entries.map(async (n) => {
      const online = await probeOnline(n.server_url);
      const ageSec = Math.floor((now - (n.updated_at || 0)) / 1000);
      return {
        ...n,
        age_seconds: ageSec,
        online,
      };
    })
  );

  probed.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return (b.updated_at || 0) - (a.updated_at || 0);
  });
  return probed;
}

async function resolveTargetNode(env, url) {
  const requested = url.searchParams.get('node');
  const nodes = await listAllNodesWithLiveProbe(env);
  if (requested) {
    const id = sanitizeNodeId(requested);
    return nodes.find((n) => n.node_id === id && n.online) || null;
  }
  return nodes.find((n) => n.online) || null;
}

async function proxyToNode(request, target, upstreamPath, url, forwardHeaders) {
  const upstreamUrl = `${target.server_url}${upstreamPath}${url.search}`;
  const fwd = new Headers();
  for (const name of forwardHeaders) {
    const val = request.headers.get(name);
    if (val) fwd.set(name, val);
  }

  const upstreamRes = await fetch(upstreamUrl, {
    method: 'POST',
    headers: fwd,
    body: request.body,
  });

  const outHeaders = new Headers(CORS_HEADERS);
  const ct = upstreamRes.headers.get('content-type');
  if (ct) outHeaders.set('Content-Type', ct);
  outHeaders.set('X-XenDrive-Node', target.node_id || target.hostname || 'xendrive');

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    headers: outHeaders,
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return json({
        ok: true,
        service: 'xendrive-discovery',
        features: ['multi-server', 'permanent-sync-proxy', 'zero-spam-kv'],
      });
    }

    if (url.pathname === '/nodes' && request.method === 'GET') {
      const nodes = await listAllNodesWithLiveProbe(env);
      return json({ nodes });
    }

    if (url.pathname === '/active' && request.method === 'GET') {
      const nodes = await listAllNodesWithLiveProbe(env);
      const requested = url.searchParams.get('node');
      const picked = requested
        ? nodes.find((n) => n.node_id === sanitizeNodeId(requested)) || null
        : nodes.find((n) => n.online) || nodes[0] || null;

      if (!picked) {
        return json({ online: false, server_url: null, nodes: [] });
      }
      return json({ ...picked, nodes });
    }

    if (url.pathname === '/register' && request.method === 'POST') {
      if (!checkClusterSecret(request, env)) {
        return json({ error: 'Unauthorized cluster secret' }, 401);
      }
      const body = await request.json().catch(() => null);
      if (!body || typeof body.server_url !== 'string' || !body.server_url.startsWith('https://')) {
        return json({ error: 'Valid https:// server_url required' }, 400);
      }

      const hostname = String(body.hostname || 'XenDrive-PC').slice(0, 64);
      const nodeId = sanitizeNodeId(body.node_id || hostname);
      const cleanUrl = body.server_url.replace(/\/+$/, '');
      const lanIp = body.lan_ip ? String(body.lan_ip).slice(0, 64) : null;
      const port = Number(body.port || 8080);

      const reg = await readRegistry(env);
      const existing = reg[nodeId];
      if (
        existing &&
        existing.server_url === cleanUrl &&
        existing.hostname === hostname &&
        existing.lan_ip === lanIp &&
        existing.port === port
      ) {
        probeCache.set(cleanUrl, { online: true, checkedAt: Date.now() });
        return json({ ok: true, skipped_kv_write: true, ...existing });
      }

      const record = {
        node_id: nodeId,
        server_url: cleanUrl,
        hostname,
        lan_ip: lanIp,
        port,
        updated_at: Date.now(),
      };
      reg[nodeId] = record;
      await env.XENDRIVE_NODES.put(REGISTRY_KEY, JSON.stringify(reg));
      probeCache.set(cleanUrl, { online: true, checkedAt: Date.now() });
      return json({ ok: true, skipped_kv_write: false, ...record });
    }

    if (url.pathname.startsWith('/nodes/') && request.method === 'DELETE') {
      if (!checkClusterSecret(request, env)) {
        return json({ error: 'Unauthorized cluster secret' }, 401);
      }
      const nodeId = sanitizeNodeId(url.pathname.slice('/nodes/'.length));
      const reg = await readRegistry(env);
      delete reg[nodeId];
      await env.XENDRIVE_NODES.put(REGISTRY_KEY, JSON.stringify(reg));
      return json({ ok: true, deleted: nodeId });
    }

    if (url.pathname === '/sync/upload' && request.method === 'POST') {
      const target = await resolveTargetNode(env, url);
      if (!target) {
        return json({ error: 'No XenDrive server node is currently online' }, 503);
      }
      return proxyToNode(request, target, '/api/ios/upload', url, [
        'content-type',
        'authorization',
        'x-sync-token',
        'x-file-name',
        'x-file-created-ms',
        'x-sync-source',
      ]);
    }

    if (url.pathname === '/sync/check-hashes' && request.method === 'POST') {
      const target = await resolveTargetNode(env, url);
      if (!target) {
        return json({ error: 'No XenDrive server node is currently online' }, 503);
      }
      return proxyToNode(request, target, '/api/sync/check-hashes', url, [
        'content-type',
        'authorization',
        'x-sync-token',
      ]);
    }

    return json({ error: 'Not found' }, 404);
  },
};
