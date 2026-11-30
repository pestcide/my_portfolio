import { useEffect, useRef, useState } from "react";

function mediaPath(source) {
  if (typeof source !== "string" || !source.startsWith("/api/private-media/")) {
    throw new Error("无效的私密图片地址");
  }
  const parsed = new URL(source, window.location.origin);
  if (parsed.origin !== window.location.origin || !/^\/api\/private-media\/[^/]+\/(800|2400)\.webp$/.test(parsed.pathname)) {
    throw new Error("无效的私密图片地址");
  }
  return parsed.pathname;
}

export default function PrivatePhotoImage({
  src,
  token,
  alt,
  className = "",
  placeholderClassName = "",
  lazy = true,
  onUnauthorized,
}) {
  const placeholder = useRef(null);
  const [intersected, setIntersected] = useState(() => typeof IntersectionObserver === "undefined");
  const [result, setResult] = useState(null);
  const ready = !lazy || intersected;

  useEffect(() => {
    if (!lazy || intersected || !placeholder.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        setIntersected(true);
      }
    });
    observer.observe(placeholder.current);
    return () => observer.disconnect();
  }, [intersected, lazy]);

  useEffect(() => {
    if (!ready || !token) return;
    const controller = new AbortController();
    let objectUrl;

    async function load() {
      try {
        const response = await fetch(mediaPath(src), {
          headers: { Authorization: "Bearer " + token },
          signal: controller.signal,
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
        });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) onUnauthorized?.();
        if (!response.ok) throw new Error("无法加载私密图片");
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setResult({ src, token, objectUrl });
      } catch {
        if (!controller.signal.aborted) setResult({ src, token, error: true });
      }
    }

    void load();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [ready, src, token, onUnauthorized]);

  const current = ready && result && result.src === src && result.token === token ? result : null;
  if (current?.objectUrl) {
    return <img src={current.objectUrl} alt={alt} className={className} decoding="async" draggable={false} />;
  }
  return (
    <span ref={placeholder} className={"grid place-items-center text-center text-xs " + placeholderClassName}>
      {current?.error ? "图片加载失败" : <span className="sr-only">正在加载图片</span>}
    </span>
  );
}
