import shutil
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from backfill_photo_variants import backfill, discover_folders
from photo_variants import SIZES, backfill_photo_variants, read_photo_variants, write_photo_variants
from private_albums import PhotoAlbums


def save_webp(directory, target, size):
    with Image.new("RGB", size, "navy") as image:
        image.save(directory / f"{target}.webp", "WEBP")


class PhotoVariantsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def test_upload_respects_orientation_and_uses_actual_unscaled_dimensions(self):
        encoded = BytesIO()
        with Image.new("RGB", (9, 5), "red") as image:
            exif = Image.Exif()
            exif[274] = 6
            image.save(encoded, "JPEG", exif=exif)
        encoded.seek(0)
        with Image.open(encoded) as image:
            supplied = write_photo_variants(image, self.root)
        self.assertEqual(supplied, {size: {"width": 5, "height": 9} for size in SIZES})
        self.assertEqual(read_photo_variants(self.root), supplied)

    def test_legacy_backfill_preserves_bytes_and_timestamp_and_repeats_safely(self):
        save_webp(self.root, 800, (800, 400))
        save_webp(self.root, 2400, (1700, 850))
        originals = {path: (path.read_bytes(), path.stat().st_mtime_ns) for path in self.root.iterdir()}

        self.assertEqual(backfill_photo_variants(self.root), {400, 1280})
        dimensions = read_photo_variants(self.root)
        self.assertEqual(dimensions[400], {"width": 400, "height": 200})
        self.assertEqual(dimensions[1280], {"width": 1280, "height": 640})
        self.assertEqual({path: (path.read_bytes(), path.stat().st_mtime_ns) for path in originals}, originals)
        self.assertEqual(backfill_photo_variants(self.root), set())

    def test_fallback_source_does_not_enlarge_small_or_narrow_photos(self):
        (self.root / "2400.webp").write_bytes(b"damaged WebP")
        save_webp(self.root, 800, (1, 790))

        self.assertEqual(backfill_photo_variants(self.root), {400, 1280})
        dimensions = read_photo_variants(self.root)
        self.assertEqual(dimensions[400], {"width": 1, "height": 400})
        self.assertEqual(dimensions[1280], {"width": 1, "height": 790})
        self.assertNotIn(2400, dimensions)
        self.assertEqual((self.root / "2400.webp").read_bytes(), b"damaged WebP")

    def test_failed_write_does_not_leave_partially_written_thumbnail(self):
        save_webp(self.root, 800, (20, 10))

        def interrupted(_image, output, *_args, **_kwargs):
            output.write(b"partial output")
            raise OSError("interrupted encoding")

        with patch.object(Image.Image, "save", interrupted), self.assertRaises(OSError):
            backfill_photo_variants(self.root)
        self.assertEqual({path.name for path in self.root.iterdir()}, {"800.webp"})

    def test_bulk_backfill_rechecks_location_after_move_or_deletion(self):
        public = self.root / "Media"
        public.mkdir()
        albums = PhotoAlbums(public, self.root / "private")
        with albums.locked():
            albums.write([])
            for directory in (public / "stay", public / "move", public / "remove", albums.private / "stay-private"):
                directory.mkdir()
                save_webp(directory, 2400, (220, 110))

        def discover_then_change(storage):
            discovered = discover_folders(storage)
            (public / "move").rename(albums.private / "move")
            shutil.rmtree(public / "remove")
            return discovered

        with patch("backfill_photo_variants.discover_folders", discover_then_change):
            report = backfill(albums)

        self.assertEqual(report["public"]["variants"], 2)
        self.assertEqual(report["private"]["variants"], 4)
        self.assertEqual(report["skipped"], 1)
        self.assertEqual(report["errors"], 0)
        self.assertTrue((albums.private / "move" / "1280.webp").is_file())
        self.assertFalse((public / "move").exists())
        self.assertFalse((public / "remove").exists())
        self.assertEqual(backfill(albums)["private"]["updated"], 0)


if __name__ == "__main__":
    unittest.main()
