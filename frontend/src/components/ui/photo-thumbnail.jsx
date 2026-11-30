import { useState } from "react";
import PrivatePhotoImage from "./private-photo-image";
import { photoDimensions, thumbnailVariants } from "@/lib/photo-variants";

export default function PhotoThumbnail({
  photo,
  sizes,
  token,
  cache,
  privateImage = photo.private,
  highPriority = false,
  className = "",
  placeholderClassName = "",
  constrainAspect = false,
  alt = photo.folder,
  onUnauthorized,
  onReady,
}) {
  const [loaded, setLoaded] = useState(false);
  const variants = thumbnailVariants(photo);
  const dimensions = photoDimensions(photo);

  if (privateImage) {
    return (
      <PrivatePhotoImage
        src={photo.thumb}
        variants={variants}
        dimensions={constrainAspect ? undefined : dimensions}
        token={token}
        cache={cache}
        alt={alt}
        className={className}
        placeholderClassName={placeholderClassName}
        highPriority={highPriority}
        onUnauthorized={onUnauthorized}
        onReady={onReady}
      />
    );
  }

  return (
    <span className={"block " + placeholderClassName}>
      <img
        src={variants.at(-1)?.url || photo.thumb}
        srcSet={variants.length > 1 ? variants.map(({ url, width }) => url + " " + width + "w").join(", ") : undefined}
        sizes={variants.length > 1 ? sizes : undefined}
        width={dimensions.width}
        height={dimensions.height}
        alt={alt}
        loading={highPriority ? "eager" : "lazy"}
        fetchPriority={highPriority ? "high" : undefined}
        decoding="async"
        className={className + " img-fade " + (loaded ? "loaded" : "")}
        onLoad={(event) => {
          setLoaded(true);
          onReady?.(event.currentTarget.currentSrc || event.currentTarget.src, event.currentTarget);
        }}
      />
    </span>
  );
}
