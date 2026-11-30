const THUMBNAIL_SIZES = [400, 800];

function usableVariant(variant) {
  return variant && typeof variant.url === "string" && variant.url &&
    Number.isFinite(variant.width) && variant.width > 0 &&
    Number.isFinite(variant.height) && variant.height > 0;
}

export function thumbnailVariants(photo) {
  const selected = new Map();
  for (const size of THUMBNAIL_SIZES) {
    const variant = photo.variants?.[size];
    if (usableVariant(variant) && !selected.has(variant.width)) {
      selected.set(variant.width, variant);
    }
  }
  return [...selected.values()].sort((left, right) => left.width - right.width);
}

export function photoDimensions(photo) {
  if (photo.width > 0 && photo.height > 0) return { width: photo.width, height: photo.height };
  const largest = thumbnailVariants(photo).at(-1);
  return largest || { width: 4, height: 3 };
}

export function previewVariants(photo) {
  const full = photo.variants?.[2400]?.url || photo.full || photo.thumb;
  const initial = photo.variants?.[1280]?.url || photo.variants?.[800]?.url || full;
  return { initial, full };
}

export const GALLERY_THUMB_SIZES =
  "(min-width: 1280px) 191px, (min-width: 1024px) calc((100vw - 312px) / 4), " +
  "(min-width: 768px) calc((100vw - 96px) / 4), calc((100vw - 64px) / 2)";

export const ADMIN_THUMB_SIZES =
  "(min-width: 1280px) 220px, (min-width: 1024px) calc((100vw - 84px) / 4), " +
  "(min-width: 640px) calc((100vw - 72px) / 3), calc((100vw - 44px) / 2)";
