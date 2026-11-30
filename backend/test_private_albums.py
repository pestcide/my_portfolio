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
        (existing / "800.webp").write_bytes(b"original")
        legacy = json.dumps({"albums": [
            {"id": "legacy", "name": "旧相册", "photos": [existing.name], "cover": existing.name}
        ]}, ensure_ascii=False).encode()
        (self.media / "albums.json").write_bytes(legacy)
        self.assertEqual(self.call("public_albums", Response())["albums"][0]["cover"]["folder"], existing.name)

        private = self.album("私密相册", True)
        photo = self.upload("单独 照片", private, True)
        self.assertTrue(photo["private"])
        self.assertTrue((self.albums.private / photo["folder"] / "2400.webp").is_file())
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
        self.assertEqual(self.call("public_image", "switch", "800.webp").headers["cache-control"], "no-store")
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
