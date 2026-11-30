import { useLayoutEffect, useRef, useState } from "react";
import { previewVariants } from "@/lib/photo-variants";
import { usePrivatePhoto } from "@/lib/use-private-photo";

const imageClass = "absolute inset-0 h-full w-full object-contain";

function LoadedThumbnail({ image }) {
  const canvas = useRef(null);
  useLayoutEffect(() => {
    if (image.complete && image.naturalWidth) {
      canvas.current.getContext("2d")?.drawImage(image, 0, 0);
    }
  }, [image]);

  return <canvas ref={canvas} width={image.naturalWidth} height={image.naturalHeight} className={imageClass} aria-hidden="true" />;
}

function PreviewLayer({ source, alt, privateImage, token, cache, onUnauthorized, hasFallback }) {
  const [loaded, setLoaded] = useState(false);
  const [broken, setBroken] = useState(false);
  const result = usePrivatePhoto({
    src: privateImage ? source : null,
    token,
    cache,
    priority: "high",
    onUnauthorized,
  });
  const src = privateImage ? result?.url : source;
  const error = broken || result?.error || !source;

  return (
    <>
      {src && !error && (
        <img
          src={src}
          alt={alt}
          className={imageClass + (loaded ? " opacity-100" : " opacity-0")}
          onLoad={() => setLoaded(true)}
          onError={() => setBroken(true)}
          decoding="async"
          fetchPriority="high"
          draggable={false}
        />
      )}
      {!loaded && (!hasFallback || error) && (
        <span
          role={error ? "alert" : "status"}
          className={(hasFallback ? "absolute inset-x-0 bottom-12 text-xs" : "absolute inset-0 grid place-items-center text-sm") + " text-center text-neutral-300"}
        >
          {error ? "当前尺寸图片加载失败" : "正在加载图片…"}
        </span>
      )}
    </>
  );
}

export default function PhotoPreview({ photo, thumbnail, thumbnailImage, privateImage = photo.private, token, cache, onUnauthorized }) {
  const [showFull, setShowFull] = useState(false);
  const { initial, full } = previewVariants(photo);
  const hasFull = full && full !== initial;

  return (
    <>
      <div className="relative h-full w-full">
        {thumbnailImage && <LoadedThumbnail image={thumbnailImage} />}
        {thumbnail && <img src={thumbnail} alt="" draggable={false} className={imageClass} />}
        <PreviewLayer
          key={initial}
          source={initial}
          alt={photo.folder}
          privateImage={privateImage}
          token={token}
          cache={cache}
          onUnauthorized={onUnauthorized}
          hasFallback={Boolean(thumbnail || thumbnailImage)}
        />
        {showFull && hasFull && (
          <PreviewLayer
            key={full}
            source={full}
            alt=""
            privateImage={privateImage}
            token={token}
            cache={cache}
            onUnauthorized={onUnauthorized}
            hasFallback
          />
        )}
      </div>
      {hasFull && (
        <button
          type="button"
          aria-pressed={showFull}
          onClick={() => setShowFull((previous) => !previous)}
          className="absolute left-4 top-4 rounded-full border border-white/20 bg-neutral-900/80 px-3 py-1.5 text-xs text-neutral-200 hover:border-white/50"
        >
          {showFull ? "返回适屏图" : "查看高清图"}
        </button>
      )}
    </>
  );
}
