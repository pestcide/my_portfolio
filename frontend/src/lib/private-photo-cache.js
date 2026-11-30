function mediaPath(source) {
  if (typeof source !== "string" || !source.startsWith("/api/private-media/")) {
    throw new Error("无效的私密图片地址");
  }
  const parsed = new URL(source, window.location.origin);
  const route = /^\/api\/private-media\/[^/]+\/(400|800|1280|2400)\.webp$/;
  if (parsed.origin !== window.location.origin || !route.test(parsed.pathname)) {
    throw new Error("无效的私密图片地址");
  }
  return parsed.pathname;
}

export function createPrivatePhotoCache() {
  const entries = new Map();
  const maximumIdle = 20;
  const maximumIdleBytes = 8 * 1024 * 1024;

  function discard(key, entry) {
    if (entries.get(key) !== entry) return;
    entries.delete(key);
    entry.controller.abort();
    if (entry.url) URL.revokeObjectURL(entry.url);
  }

  function trim() {
    const idle = [...entries].filter(([, entry]) => entry.uses === 0);
    let count = idle.length;
    let bytes = idle.reduce((total, [, entry]) => total + entry.bytes, 0);
    for (const [key, entry] of idle) {
      if (count <= maximumIdle && bytes <= maximumIdleBytes) break;
      discard(key, entry);
      count--;
      bytes -= entry.bytes;
    }
  }

  function acquire(source, token, priority) {
    const path = mediaPath(source);
    const key = token + "\n" + path;
    let entry = entries.get(key);
    if (entry) entries.delete(key);
    else {
      const controller = new AbortController();
      const pending = { uses: 0, controller, url: null, bytes: 0, promise: null };
      pending.promise = fetch(path, {
        headers: { Authorization: "Bearer " + token },
        signal: controller.signal,
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        priority,
      }).then((response) => {
        if (!response.ok) {
          throw Object.assign(new Error("无法加载私密图片"), { status: response.status });
        }
        return response.blob();
      }).then((blob) => {
        if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
        pending.url = URL.createObjectURL(blob);
        pending.bytes = blob.size;
        return pending.url;
      }).catch((error) => {
        discard(key, pending);
        throw error;
      });
      entry = pending;
    }
    entries.set(key, entry);
    entry.uses++;
    return {
      promise: entry.promise,
      release() {
        entry.uses--;
        if (entry.uses === 0) {
          if (!entry.url) discard(key, entry);
          else trim();
        }
      },
    };
  }

  function peek(source, token) {
    if (!source || !token) return null;
    return entries.get(token + "\n" + mediaPath(source))?.url || null;
  }

  function clear() {
    for (const [key, entry] of entries) discard(key, entry);
  }

  return { acquire, peek, clear };
}
