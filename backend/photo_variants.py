import os
import tempfile
from functools import lru_cache
from pathlib import Path
from stat import S_IMODE, S_ISREG

from PIL import Image, ImageOps


SIZES = {400: 75, 800: 75, 1280: 82, 2400: 85}
VARIANT_FILES = {f"{target}.webp": target for target in SIZES}
BACKFILL_SOURCES = {400: (800, 2400), 1280: (2400, 800)}
IMAGE_ERRORS = (OSError, SyntaxError, ValueError, Image.DecompressionBombError)


@lru_cache(maxsize=4096)
def _dimensions(path, signature):
    # Pillow opens the whole WebP container, so reuse dimensions until the file changes.
    try:
        with Image.open(path) as image:
            if image.format != "WEBP":
                return None
            width, height = image.size
            if image.getexif().get(274) in (5, 6, 7, 8):
                width, height = height, width
            return width, height
    except IMAGE_ERRORS:
        return None


def read_photo_variants(directory):
    directory = Path(directory)
    if directory.is_symlink():
        return {}

    variants = {}
    try:
        with os.scandir(directory) as entries:
            for entry in entries:
                target = VARIANT_FILES.get(entry.name)
                if target is None:
                    continue
                try:
                    stat = entry.stat(follow_symlinks=False)
                except OSError:
                    continue
                if not S_ISREG(stat.st_mode):
                    continue
                signature = (stat.st_mtime_ns, stat.st_ctime_ns, stat.st_size, stat.st_ino)
                dimensions = _dimensions(Path(entry.path), signature)
                if dimensions is not None:
                    variants[target] = {"width": dimensions[0], "height": dimensions[1]}
    except OSError:
        pass
    return dict(sorted(variants.items()))


def _missing(path):
    return not path.exists() and not path.is_symlink()


def _write_variant(image, path, target, mode):
    if not _missing(path):
        return False

    fd, temporary = tempfile.mkstemp(prefix=".photo-variant-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as output, image.copy() as scaled:
            scaled.thumbnail((target, target), Image.Resampling.LANCZOS)
            scaled.save(output, "WEBP", quality=SIZES[target], method=6)
        os.chmod(temporary, mode)
        if not _missing(path):
            return False
        os.replace(temporary, path)
        return True
    finally:
        Path(temporary).unlink(missing_ok=True)


def write_photo_variants(image, directory):
    """Write missing renditions into an existing photo directory or upload staging area."""
    directory = Path(directory)
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError("Photo directory is invalid")

    with ImageOps.exif_transpose(image) as upright, upright.convert("RGB") as rgb:
        for target in SIZES:
            _write_variant(rgb, directory / f"{target}.webp", target, 0o644)
    return read_photo_variants(directory)


def backfill_photo_variants(directory):
    """Derive the new sizes from existing WebPs while the caller owns the photo lock."""
    directory = Path(directory)
    variants = read_photo_variants(directory)
    added = set()
    for target, preferred in BACKFILL_SOURCES.items():
        destination = directory / f"{target}.webp"
        if not _missing(destination):
            continue

        # Prefer the nearest source that satisfies the target, or the largest one available.
        candidates = [size for size in preferred if size in variants]
        candidates.sort(key=lambda size: min(target, max(variants[size].values())), reverse=True)
        for size in candidates:
            source = directory / f"{size}.webp"
            try:
                mode = S_IMODE(source.stat().st_mode) & 0o666
                with Image.open(source) as original, ImageOps.exif_transpose(original) as upright:
                    rgb = upright.convert("RGB")
            except IMAGE_ERRORS:
                continue
            with rgb:
                if _write_variant(rgb, destination, target, mode):
                    added.add(target)
            break
    return added
