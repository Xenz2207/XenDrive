const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Cluster-Secret',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return json({ ok: true, service: 'xendrive-discovery' });
    }

    if (url.pathname === '/active' && request.method === 'GET') {
      const raw = await env.XENDRIVE_NODES.get('active_node');
      if (!raw) {
        return json({ online: false, server_url: null });
      }
      const data = JSON.parse(raw);
      const ageSec = Math.floor((Date.now() - (data.updated_at || 0)) / 1000);
      return json({
        online: ageSec < 180,
        age_seconds: ageSec,
        ...data,
      });
    }

    if (url.pathname === '/register' && request.method === 'POST') {
      const provided =
        request.headers.get('X-Cluster-Secret') ||
        (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      if (env.CLUSTER_SECRET && provided !== env.CLUSTER_SECRET) {
        return json({ error: 'Unauthorized cluster secret' }, 401);
      }

      const body = await request.json().catch(() => null);
      if (!body || typeof body.server_url !== 'string' || !body.server_url.startsWith('https://')) {
        return json({ error: 'Valid https:// server_url required' }, 400);
      }

      const record = {
        server_url: body.server_url.replace(/\/+$/, ''),
        hostname: String(body.hostname || 'XenDrive-PC').slice(0, 64),
        lan_ip: body.lan_ip ? String(body.lan_ip).slice(0, 64) : null,
        port: Number(body.port || 8080),
        updated_at: Date.now(),
      };
      await env.XENDRIVE_NODES.put('active_node', JSON.stringify(record));
      return json({ ok: true, ...record });
    }

    return json({ error: 'Not found' }, 404);
  },
};
