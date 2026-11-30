import { useEffect, useState } from "react";
import { createPrivatePhotoCache } from "./private-photo-cache";

export function usePrivatePhotoCache(enabled = true, token = null) {
  const [cache] = useState(createPrivatePhotoCache);
  useEffect(() => () => cache.clear(), [cache, enabled, token]);
  return cache;
}

export function usePrivatePhoto({ src, token, cache, priority, onUnauthorized }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!src || !token || !cache) return;
    let active = true;
    let request;

    async function load() {
      try {
        request = cache.acquire(src, token, priority);
        const url = await request.promise;
        if (active) setResult({ src, token, url });
      } catch (error) {
        if (!active) return;
        if (error.status === 401 || error.status === 403) onUnauthorized?.();
        if (error.name !== "AbortError") setResult({ src, token, error: true });
      }
    }

    void load();
    return () => {
      active = false;
      request?.release();
    };
  }, [cache, onUnauthorized, priority, src, token]);

  if (!result || result.src !== src || result.token !== token) return null;
  if (result.url && cache?.peek(src, token) !== result.url) return null;
  return result;
}
