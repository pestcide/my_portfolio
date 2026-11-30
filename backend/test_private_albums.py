import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException, Response, UploadFile
from PIL import Image
from starlette.datastructures import Headers

from photo_variants import read_photo_variants
from private_albums import PhotoAlbums, UNCATEGORIZED_ID


class PrivateAlbumTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.media = root / "Media"
        self.media.mkdir()
        self.albums = PhotoAlbums(self.media, root / "backend" / ".private-media")
        self.routes = {route.endpoint.__name__: route for route in self.albums.router().routes}

    def call(self, route, *args):
        return self.routes[route].endpoint(*args)

    def assert_status(self, code, route, *args):
        with self.assertRaises(HTTPException) as result:
            self.call(route, *args)
        self.assertEqual(result.exception.status_code, code)

    @staticmethod
    def image(name):
        data = BytesIO()
        Image.new("RGB", (3, 2), "red").save(data, "PNG")
        data.seek(0)
        return UploadFile(data, filename=f"{name}.png", headers=Headers({"content-type": "image/png"}))

    def album(self, name, private=False):
        return self.call("create_album", {"name": name, "private": private})["id"]

    def upload(self, name, album, private):
        return self.call("upload", self.image(name), album, private)

    def test_legacy_import_private_albums_and_direct_urls(self):
        existing = self.media / "原有 照片"
        existing.mkdir()
        Image.new("RGB", (800, 450)).save(existing / "800.webp")
        Image.new("RGB", (1600, 900)).save(existing / "2400.webp")
        legacy = json.dumps({"albums": [
            {"id": "legacy", "name": "旧相册", "photos": [existing.name], "cover": existing.name}
        ]}, ensure_ascii=False).encode()
        (self.media / "albums.json").write_bytes(legacy)
        with patch("private_albums.read_photo_variants", wraps=read_photo_variants) as inspect:
            public = self.call("public_albums", Response())
        cover = public["albums"][0]["cover"]
        self.assertEqual(cover, public["all_photos"][0])
        self.assertEqual(cover["folder"], existing.name)
        self.assertEqual(set(cover["variants"]), {"800", "2400"})
        self.assertEqual((cover["width"], cover["height"]), (1600, 900))
        self.assertEqual(cover["thumb"], cover["variants"]["800"]["url"])
        self.assertEqual(cover["full"], cover["variants"]["2400"]["url"])
        inspect.assert_called_once_with(existing)

        private = self.album("私密相册", True)
        photo = self.upload("单独 照片", private, True)
        self.assertTrue(photo["private"])
        self.assertEqual(set(photo["variants"]), {"400", "800", "1280", "2400"})
        for size, variant in photo["variants"].items():
            self.assertTrue((self.albums.private / photo["folder"] / f"{size}.webp").is_file())
            self.assertEqual((variant["width"], variant["height"]), (3, 2))
            self.assertTrue(variant["url"].startswith("/api/private-media/"))
        self.assertFalse((self.media / photo["folder"]).exists())
        self.assertEqual((self.media / "albums.json").read_bytes(), legacy)
        self.assertIn(private, self.albums.metadata.read_text(encoding="utf-8"))
        self.assertEqual([row["id"] for row in self.call("public_albums", Response())["albums"]], ["legacy"])
        self.assertEqual([row["folder"] for row in self.call("public_photos", Response())], [existing.name])
        self.assert_status(404, "public_image", photo["folder"], "2400.webp")
        self.assertEqual(self.call("private_image", photo["folder"], "2400.webp").headers["cache-control"], "private, no-store")
        payload = self.call("private_albums", Response())
        self.assertEqual(payload["albums"][0]["cover"], {key: value for key, value in photo.items() if key != "msg"})
        self.assertEqual(payload["uncategorized"]["photos"], [])
        self.assertEqual(len(self.call("admin_albums", Response())["all_photos"]), 2)
        for route in ("admin_albums", "private_albums", "private_image"):
            self.assertTrue(self.routes[route].dependencies)

    def test_explicit_visibility_changes_and_safe_removal(self):
        album = self.album("开始公开")
        self.upload("switch", album, False)
        self.call("update_album", album, {"private": True})
        self.assert_status(404, "public_image", "switch", "800.webp")
        self.assert_status(409, "delete_album", album)
        self.assert_status(409, "unassign_photos", album, {"folders": ["switch"]})
        self.assert_status(409, "move_photos", UNCATEGORIZED_ID, {"folders": ["switch"], "confirm_public": False})
        self.assert_status(409, "move_photos", UNCATEGORIZED_ID, {"folders": ["switch"]})
        self.assert_status(409, "upload", self.image("blocked"), album, False)
        self.assertFalse((self.media / "blocked").exists())
        self.assertFalse((self.albums.private / "blocked").exists())

        self.call("update_album", album, {"private": False})
        self.assertEqual(self.call("public_image", "switch", "800.webp").headers["cache-control"], "private, no-cache")
        self.assert_status(404, "private_image", "switch", "800.webp")
        private = self.album("移入私密", True)
        self.call("move_photos", private, {"folders": ["switch"], "expected_private": True})
        self.assert_status(409, "move_photos", UNCATEGORIZED_ID, {"folders": ["switch"], "expected_private": True})
        self.call("move_photos", UNCATEGORIZED_ID, {"folders": ["switch"], "confirm_public": True})
        self.assertEqual(self.call("public_albums", Response())["uncategorized"]["photos"][0]["folder"], "switch")
        self.call("move_photos", private, {"folders": ["switch"]})
        self.call("delete_photo", "switch")
        self.call("delete_album", private)
        self.assert_status(404, "private_image", "switch", "800.webp")

    def test_public_etag_revalidates_only_currently_public_photos(self):
        album = self.album("ETag")
        uploaded = self.upload("etag", album, False)
        self.assertTrue(uploaded["variants"]["400"]["url"].startswith("/Media/"))
        original = self.call("public_image", "etag", "400.webp")
        etag = original.headers["etag"]
        self.assertEqual(original.status_code, 200)
        self.assertEqual(original.headers["cache-control"], "private, no-cache")

        with patch.object(Path, "read_bytes", side_effect=AssertionError("matched ETag must not read bytes")):
            cached = self.call("public_image", "etag", "400.webp", f'"other", {etag[2:]}')
            self.assertEqual(self.call("public_image", "etag", "400.webp", "*").status_code, 304)
            head = self.call("public_image_head", "etag", "400.webp")
        self.assertEqual(cached.status_code, 304)
        self.assertEqual(cached.headers["etag"], etag)
        self.assertEqual(cached.headers["cache-control"], "private, no-cache")
        self.assertEqual(cached.body, b"")
        self.assertEqual(head.headers["etag"], etag)
        self.assertEqual(head.headers["content-length"], str(len(original.body)))
        self.assertEqual(head.body, b"")
        self.assertEqual(self.call("public_image", "etag", "400.webp", '"not-the-tag"').status_code, 200)

        self.call("update_album", album, {"private": True})
        for condition in (etag, "*"):
            with self.assertRaises(HTTPException) as missing:
                self.call("public_image", "etag", "400.webp", condition)
            self.assertEqual(missing.exception.status_code, 404)
            self.assertEqual(missing.exception.headers["Cache-Control"], "no-store")
        private = self.albums.image("etag", "400.webp", True, etag)
        self.assertEqual(private.status_code, 200)
        self.assertNotIn("etag", private.headers)
        self.assertEqual(private.headers["cache-control"], "private, no-store")
        self.assertEqual(private.body, original.body)

    def test_legacy_without_full_size_uses_existing_thumbnail(self):
        folder = self.media / "thumb-only"
        folder.mkdir()
        Image.new("RGB", (600, 800)).save(folder / "800.webp")
        photo = self.call("public_photos", Response())[0]
        self.assertEqual(photo["thumb"], photo["full"])
        self.assertEqual(set(photo["variants"]), {"800"})
        self.assertEqual((photo["width"], photo["height"]), (600, 800))
        self.assert_status(404, "public_image", folder.name, "400.webp", "*")

    def test_concurrent_uploads_keep_membership_and_failed_publication_rolls_back(self):
        album = self.album("批量上传", True)
        with ThreadPoolExecutor() as workers:
            list(workers.map(lambda name: self.upload(name, album, True), ("one", "two", "three")))
        paths = self.call("private_albums", Response())["albums"][0]["photos"]
        self.assertEqual({photo["folder"] for photo in paths}, {"one", "two", "three"})

        rename = Path.rename

        def blocked(source, destination):
            if source.name == "two" and Path(destination).parent == self.media:
                raise OSError("injected move failure")
            return rename(source, destination)

        with patch.object(Path, "rename", blocked):
            self.assert_status(500, "update_album", album, {"private": False})
        self.assertFalse(self.albums.pending.exists())
        self.assertEqual(len(self.call("private_albums", Response())["all_photos"]), 3)
        self.assertEqual(self.call("public_photos", Response()), [])
        for folder in ("one", "two", "three"):
            self.assertFalse((self.media / folder).exists())
            self.assertTrue((self.albums.private / folder / "2400.webp").exists())

    def test_interrupted_publication_recovers_before_public_reads(self):
        album = self.album("恢复私密", True)
        self.upload("recover", album, True)
        with self.albums.locked():
            original = self.albums.read()
            self.albums.write_json(self.albums.pending, {"albums": original, "folders": [["recover", True]]})
            self.albums.write([dict(original[0], private=False)])
            (self.albums.private / "recover").rename(self.media / "recover")

        self.assert_status(404, "public_image", "recover", "800.webp")
        self.assertFalse((self.media / "recover").exists())
        self.assertTrue(self.call("private_image", "recover", "800.webp").body)


if __name__ == "__main__":
    unittest.main()
