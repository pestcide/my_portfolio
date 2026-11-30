import { useEffect, useRef, useState } from "react";
import { usePrivatePhoto } from "@/lib/use-private-photo";

const nearbyCallbacks = new WeakMap();
let viewportObserver;

function watchNearby(element, callback) {
  viewportObserver ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      nearbyCallbacks.get(target)?.();
      nearbyCallbacks.delete(target);
      viewportObserver.unobserve(target);
    }
  }, { rootMargin: "160px 0px" });

  nearbyCallbacks.set(element, callback);
  viewportObserver.observe(element);
  return () => {
    nearbyCallbacks.delete(element);
    viewportObserver.unobserve(element);
  };
}

export default function PrivatePhotoImage({
  src,
  variants = [],
  dimensions,
  token,
  cache,
  alt,
  className = "",
  placeholderClassName = "",
  highPriority = false,
  onUnauthorized,
  onReady,
}) {
  const frame = useRef(null);
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === "undefined");
  const [pixelWidth, setPixelWidth] = useState(0);
  const responsive = variants.length > 1;

  useEffect(() => {
    if (nearViewport || !frame.current) return;
    return watchNearby(frame.current, () => setNearViewport(true));
  }, [nearViewport]);

  useEffect(() => {
    const element = frame.current;
    if (!nearViewport || !responsive || !element) return;

    const measure = () => {
      setPixelWidth(Math.ceil(element.getBoundingClientRect().width * (window.devicePixelRatio || 1)));
    };
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      window.addEventListener("resize", measure);
      return () => {
        observer.disconnect();
        window.removeEventListener("resize", measure);
      };
    }

    const animation = requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(animation);
      window.removeEventListener("resize", measure);
    };
  }, [nearViewport, responsive]);

  const target = responsive && pixelWidth
    ? (variants.find((variant) => variant.width >= pixelWidth) || variants.at(-1)).url
    : variants[0]?.url || src;
  const activeSrc = nearViewport && (!responsive || pixelWidth) ? target : null;
  const result = usePrivatePhoto({
    src: activeSrc,
    cache,
    token,
    priority: highPriority ? "high" : "auto",
    onUnauthorized,
  });

  return (
    <span
      ref={frame}
      style={dimensions ? { aspectRatio: dimensions.width + " / " + dimensions.height } : undefined}
      className={"block " + placeholderClassName}
    >
      {result?.url ? (
        <img
          src={result.url}
          alt={alt}
          className={className}
          decoding="async"
          draggable={false}
          onLoad={() => onReady?.(activeSrc)}
        />
      ) : (
        <span className="grid h-full min-h-4 w-full place-items-center px-1 text-center text-xs">
          {result?.error ? "图片加载失败" : <span className="sr-only">正在加载图片</span>}
        </span>
      )}
    </span>
  );
}
