from pathlib import Path

from PIL import Image

from photo_variants import SIZES, write_photo_variants


SOURCE_DIR = Path("src/assets/photos")
EXTS = {".jpg", ".jpeg", ".png", ".JPG", ".JPEG", ".PNG"}


def is_image_processed(img_path: Path) -> bool:
    out_dir = img_path.with_suffix("")
    return all((out_dir / f"{size}.webp").is_file() for size in SIZES)


def process_image(img_path: Path):
    print(f"Processing: {img_path}")
    out_dir = img_path.with_suffix("")
    out_dir.mkdir(exist_ok=True)

    with Image.open(img_path) as image:
        variants = write_photo_variants(image, out_dir)
    for target, dimensions in variants.items():
        out_path = out_dir / f"{target}.webp"
        print(f"  → {out_path} ({dimensions['width']}x{dimensions['height']})")


def main():
    processed_count = 0
    skipped_count = 0

    for path in SOURCE_DIR.glob("*"):
        if path.is_file() and path.suffix in EXTS:
            if is_image_processed(path):
                print(f"Skipping (already processed): {path}")
                skipped_count += 1
            else:
                process_image(path)
                processed_count += 1

    print(f"\n✅ Complete! Processed: {processed_count}, Skipped: {skipped_count}")


if __name__ == "__main__":
    main()
