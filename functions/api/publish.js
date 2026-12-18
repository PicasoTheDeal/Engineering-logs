export async function onRequest(context) {
  const { request, env } = context;
  const repo = "PicasoTheDeal/engineering-logs";
  const token = env.GITHUB_TOKEN;

  const json = (data, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  const GH = `https://api.github.com/repos/${repo}`;
  const ghHeaders = {
    "Authorization": `Bearer ${token}`,
    "User-Agent": "Cloudflare-Pages-Worker",
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  const gh = async (url, init = {}) => {
    const res = await fetch(url, {
      ...init,
      headers: { ...ghHeaders, ...(init.headers || {}) },
    });
    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`github ${res.status} ${url.replace(GH, "")}: ${text.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }
    return res;
  };
  const ghJSON = async (url, method, body) =>
    (await gh(url, method ? {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    } : {})).json();

  const b64encode = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
  const b64decode = (s) =>
    new TextDecoder().decode(
      Uint8Array.from(atob(String(s).replace(/\s/g, "")), (c) => c.charCodeAt(0))
    );

  const getSha = async (path, ref) => {
    const q = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    const res = await fetch(`${GH}/contents/${path}${q}`, { headers: ghHeaders });
    if (res.status === 404) return null;
    if (!res.ok) {
      const t = await res.text();
      throw new Error(`github ${res.status} read ${path}: ${t.slice(0, 200)}`);
    }
    const data = await res.json();
    return { sha: data.sha, content: b64decode(data.content || "") };
  };

  // Post ids become repo paths (posts/{id}.json): keep them to a safe charset.
  const validId = (id) => typeof id === "string" && /^[\w.-]{1,120}$/.test(id) && !id.includes("..");

  // ---- images ---------------------------------------------------------------
  // Images arrive as base64 with a ref number (@01, @02 … in the markdown).
  // Each one is renamed to {id}-{NN}.{ext} and stored in assets/images/{id}/.
  const MAX_IMAGES = 100;
  const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // Pages serves assets up to 25 MiB
  const EXT_BY_TYPE = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
  const ALLOWED_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

  // Check the first bytes so only real images get committed.
  const sniff = (b64) => {
    let head;
    try { head = atob(String(b64).slice(0, 24)); } catch (_) { return null; }
    const b = (i) => head.charCodeAt(i);
    if (b(0) === 0x89 && head.slice(1, 4) === "PNG") return "png";
    if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return "jpg";
    if (head.slice(0, 4) === "GIF8") return "gif";
    if (head.slice(0, 4) === "RIFF" && head.slice(8, 12) === "WEBP") return "webp";
    return null;
  };

  const checkImages = (images) => {
    if (images == null) return { list: [] };
    if (!Array.isArray(images)) return { error: "images must be an array" };
    if (images.length > MAX_IMAGES) return { error: `Too many images (max ${MAX_IMAGES})` };
    const seen = new Set();
    const list = [];
    for (const img of images) {
      const ref = Number(img && img.ref);
      const name = String((img && img.name) || "image");
      if (!Number.isInteger(ref) || ref < 1 || ref > 9999 || seen.has(ref)) {
        return { error: `Bad image ref for "${name}"` };
      }
      seen.add(ref);
      const data = String((img && img.data) || "").replace(/\s/g, "");
      if (!data) return { error: `"${name}" is empty` };
      const bytes = Math.floor((data.length * 3) / 4);
      if (bytes > MAX_IMAGE_BYTES) return { error: `"${name}" is over 20 MB` };
      const real = sniff(data);
      if (!real) return { error: `"${name}" is not a png, jpg, gif or webp image` };
      let ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1];
      ext = ext ? ext.toLowerCase() : EXT_BY_TYPE[img.type] || real;
      if (!ALLOWED_EXT.has(ext)) ext = real;
      if (ext === "jpeg") ext = "jpg";
      list.push({ ref, name, ext, data });
    }
    list.sort((a, b) => a.ref - b.ref);
    return { list };
  };

  // Highest {id}-NN already in assets/images/{id}/, so re-publishing never overwrites.
  const lastImageNumber = async (id, ref) => {
    const res = await fetch(`${GH}/contents/assets/images/${id}?ref=${encodeURIComponent(ref)}`, { headers: ghHeaders });
    if (res.status === 404) return 0;
    if (!res.ok) throw new Error(`github ${res.status} list images/${id}`);
    const items = await res.json();
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`^${esc}-(\\d+)\\.[a-z0-9]+$`, "i");
    let max = 0;
    for (const it of Array.isArray(items) ? items : []) {
      const m = String(it.name || "").match(re);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return max;
  };

  // Swap @01 / @1 / original-file-name references for the final image path.
  const rewriteRefs = (content, map) => {
    if (!map.size) return content;
    content = content.replace(
      /(!\[[^\]]*\]\(\s*<?)([^)\s>]+)(>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\))/g,
      (m, a, key, b) => (map.has(key) ? a + map.get(key) + b : m)
    );
    content = content.replace(
      /(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi,
      (m, a, q, key) => (map.has(key) ? a + q + map.get(key) + q : m)
    );
    return content;
  };

  try {
    if (!token) {
      return json({ error: "Server misconfigured", details: "GITHUB_TOKEN env var is not set" }, 500);
    }

    let branch = "main";
    {
      const probe = await fetch(GH, { headers: ghHeaders });
      if (probe.status === 401) {
        return json({ error: "GitHub auth failed", details: "401 — GITHUB_TOKEN is invalid or expired" }, 502);
      }
      if (probe.status === 404) {
        return json({ error: "GitHub repo not visible", details: `404 — check repo slug "${repo}" and GITHUB_TOKEN scope` }, 502);
      }
      if (!probe.ok) {
        return json({ error: "GitHub probe failed", details: `${probe.status}` }, 502);
      }
      try { branch = (await probe.json()).default_branch || "main"; } catch (_) {}
    }

    if (request.method === "DELETE") {
      const { secret, id } = await request.json();
      if (!secret || secret !== env.ADMIN_SECRET) {
        return json({ error: "Access token validation failure." }, 401);
      }
      if (!id) return json({ error: "Missing node id" }, 400);
      if (!validId(id)) return json({ error: "Invalid node id", details: "letters, digits, '-', '_' and '.' only" }, 400);

      const existing = await getSha(`posts/${id}.json`);
      if (!existing) return json({ error: `Node "${id}" not found` }, 404);

      await gh(`${GH}/contents/posts/${id}.json`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: `system(log): purging node ${id}`,
          sha: existing.sha,
        }),
      });

      const manifest = await getSha("posts.json");
      if (manifest) {
        const list = JSON.parse(manifest.content);
        const next = list.filter((p) => p.id !== id);
        await gh(`${GH}/contents/posts.json`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: "system(manifest): prune log index",
            content: b64encode(JSON.stringify(next, null, 2)),
            sha: manifest.sha,
          }),
        });
      }

      return json({ success: true });
    }

    if (request.method === "POST") {
      const body = await request.json();
      const { secret, id, title, category, readTime, excerpt, content, images } = body;

      if (!secret || secret !== env.ADMIN_SECRET) return json({ error: "Unauthorized" }, 401);
      if (!id || !title || !content) {
        return json({ error: "Missing required fields", details: "id, title, content required" }, 400);
      }
      if (!validId(id)) return json({ error: "Invalid node id", details: "letters, digits, '-', '_' and '.' only" }, 400);

      const checked = checkImages(images);
      if (checked.error) return json({ error: "Image rejected", details: checked.error }, 400);
      const imgs = checked.list;

      const date = new Date().toLocaleDateString("en-US", {
        year: "numeric", month: "short", day: "numeric",
      });

      // Upload image bytes once; the commit below can be retried without re-uploading.
      const blobShas = [];
      for (let i = 0; i < imgs.length; i += 5) {
        const shas = await Promise.all(
          imgs.slice(i, i + 5).map((img) =>
            ghJSON(`${GH}/git/blobs`, "POST", { content: img.data, encoding: "base64" }).then((r) => r.sha)
          )
        );
        blobShas.push(...shas);
      }

      // Post, images and manifest go in as ONE commit, so Pages rebuilds once.
      let result = null;
      for (let attempt = 1; attempt <= 3 && !result; attempt++) {
        const head = await ghJSON(`${GH}/git/ref/heads/${branch}`);
        const headSha = head.object.sha;
        const headCommit = await ghJSON(`${GH}/git/commits/${headSha}`);

        const start = imgs.length ? await lastImageNumber(id, headSha) : 0;
        const map = new Map();
        const placed = imgs.map((img, i) => {
          const n = start + i + 1;
          const file = `${id}-${String(n).padStart(2, "0")}.${img.ext}`;
          const path = `/assets/images/${id}/${file}`;
          map.set(`@${img.ref}`, path);
          map.set(`@${String(img.ref).padStart(2, "0")}`, path);
          if (!map.has(img.name)) map.set(img.name, path);
          return { ref: `@${String(img.ref).padStart(2, "0")}`, from: img.name, file, path, sha: blobShas[i] };
        });

        const finalContent = rewriteRefs(String(content), map);
        const postPayload = { id, title, category, readTime, date, excerpt, content: finalContent };

        const manifest = await getSha("posts.json", headSha);
        const list = manifest ? JSON.parse(manifest.content) : [];
        const next = list.filter((item) => item.id !== id);
        next.unshift({ id, title, category, readTime, date, excerpt });

        const tree = await ghJSON(`${GH}/git/trees`, "POST", {
          base_tree: headCommit.tree.sha,
          tree: [
            { path: `posts/${id}.json`, mode: "100644", type: "blob", content: JSON.stringify(postPayload, null, 2) },
            { path: "posts.json", mode: "100644", type: "blob", content: JSON.stringify(next, null, 2) },
            ...placed.map((p) => ({ path: p.path.slice(1), mode: "100644", type: "blob", sha: p.sha })),
          ],
        });

        const commit = await ghJSON(`${GH}/git/commits`, "POST", {
          message: `system(log): write ${id}` + (placed.length ? ` + ${placed.length} image${placed.length > 1 ? "s" : ""}` : ""),
          tree: tree.sha,
          parents: [headSha],
        });

        try {
          await ghJSON(`${GH}/git/refs/heads/${branch}`, "PATCH", { sha: commit.sha, force: false });
          result = { commit: commit.sha, images: placed.map(({ sha, ...rest }) => rest) };
        } catch (e) {
          // 422 = branch moved while we were building the commit: rebuild on the new head.
          if (e.status !== 422 || attempt === 3) throw e;
        }
      }

      return json({ success: true, ...result });
    }

    return json({ error: "Method not allowed" }, 405);
  } catch (e) {
    console.error("[publish] fault:", e.stack || e);
    return json({ error: "System fault", details: e.message || String(e) }, 500);
  }
}
