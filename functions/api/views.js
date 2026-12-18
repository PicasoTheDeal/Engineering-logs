// Per-post view counter, one view per device.
//
//   GET  /api/views          -> { "<post-id>": count, ... }   (feed cards)
//   GET  /api/views?id=X     -> { id, views }
//   POST /api/views {id}     -> { id, views }                 (post page, counts this device once)
//
// A device is a random id kept in an HttpOnly cookie (tsdev). Same browser = same
// device, forever; a new browser, incognito window or cleared cookies counts again.
// Storage is Cloudflare D1, bound to this Pages project as `DB`.

const COOKIE = "tsdev";
// Read-only counts are public so tetstack.dev can show them on its Writing cards.
const CORS = { "Access-Control-Allow-Origin": "*" };
const TWO_YEARS = 60 * 60 * 24 * 730;
const validId = (id) => typeof id === "string" && /^[\w.-]{1,120}$/.test(id) && !id.includes("..");
const validDevice = (d) => typeof d === "string" && /^[0-9a-f-]{36}$/.test(d);

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra },
  });

let tableReady = false;
async function ensureTable(db) {
  if (tableReady) return;
  await db.prepare(
    "CREATE TABLE IF NOT EXISTS views (post_id TEXT NOT NULL, device_id TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (post_id, device_id))"
  ).run();
  tableReady = true;
}

function readCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

async function countFor(db, id) {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM views WHERE post_id = ?").bind(id).first();
  return row ? Number(row.n) : 0;
}

export async function onRequest(context) {
  const { request, env } = context;
  const db = env.DB;
  if (!db) return json({ error: "views not configured", details: "bind a D1 database as DB" }, 503);

  try {
    await ensureTable(db);
    const url = new URL(request.url);

    if (request.method === "GET") {
      const id = url.searchParams.get("id");
      if (id) {
        if (!validId(id)) return json({ error: "Invalid id" }, 400);
        return json({ id, views: await countFor(db, id) }, 200, CORS);
      }
      const { results } = await db.prepare("SELECT post_id, COUNT(*) AS n FROM views GROUP BY post_id").all();
      const out = {};
      for (const r of results || []) out[r.post_id] = Number(r.n);
      return json(out, 200, CORS);
    }

    if (request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch (_) {}
      const id = body && body.id;
      if (!validId(id)) return json({ error: "Invalid id" }, 400);

      // Only count posts that actually exist (Pages answers unknown paths with
      // index.html and a 200, so check the JSON itself).
      const post = await env.ASSETS.fetch(new URL(`/posts/${encodeURIComponent(id)}.json`, url));
      let found = null;
      if (post.ok) { try { found = await post.json(); } catch (_) {} }
      if (!found || found.id !== id) return json({ error: "Unknown post" }, 404);

      let device = readCookie(request, COOKIE);
      const headers = {};
      if (!validDevice(device)) {
        device = crypto.randomUUID();
        headers["Set-Cookie"] = `${COOKIE}=${device}; Max-Age=${TWO_YEARS}; Path=/api/views; HttpOnly; Secure; SameSite=Lax`;
      }

      await db.prepare("INSERT OR IGNORE INTO views (post_id, device_id, ts) VALUES (?, ?, ?)")
        .bind(id, device, Date.now()).run();
      return json({ id, views: await countFor(db, id) }, 200, headers);
    }

    return json({ error: "Method not allowed" }, 405);
  } catch (e) {
    console.error("[views] fault:", e.stack || e);
    return json({ error: "views fault", details: e.message || String(e) }, 500);
  }
}
