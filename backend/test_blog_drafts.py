from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from fastapi import HTTPException, Response

from blog_drafts import BlogDrafts, DiscardPost, DraftFields, NewPost, PublishPost, SavePost


class BlogDraftTests(TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.blogs = root / "Blogs"
        self.blogs.mkdir()
        self.columns = []
        draft_store = BlogDrafts(
            self.blogs, root / "private", lambda: (self.columns, set()),
            lambda columns: setattr(self, "columns", columns),
        )
        self.actions = {route.name: route.endpoint for route in draft_store.router().routes}

    def test_publish_with_blank_summary_stays_published(self):
        draft = self.actions["create_post"](NewPost(title="Example"))
        fields = {
            "title": draft["title"],
            "summary": "",
            "column_id": None,
            "content": "# Example\n\nAn automatically summarized paragraph.\n",
        }
        saved = self.actions["save_post"](draft["folder"], SavePost(**fields, version=draft["version"]))
        self.assertFalse((self.blogs / draft["folder"]).exists())

        published = self.actions["publish_post"](draft["folder"], PublishPost(version=saved["version"]))
        self.assertEqual(published["summary"], "")
        self.assertEqual(published["status"], "published")

        unchanged = self.actions["save_post"](draft["folder"], SavePost(**fields, version=published["version"]))
        self.assertEqual(unchanged["version"], published["version"])
        self.assertEqual(unchanged["status"], "published")

    def test_existing_article_keeps_original_until_publish(self):
        folder = "Existing article"
        original_path = self.blogs / folder / "article.md"
        original_path.parent.mkdir()
        original_path.write_bytes(b"# Existing title\n\nOriginal.\n")
        initial = self.actions["get_post"](folder, Response())
        newer_text = "# Existing title\n\nUpdated.\n"
        edit = SavePost(
            title="Updated title", summary="", column_id=None,
            content=newer_text, version=initial["version"],
        )

        saved = self.actions["save_post"](folder, edit)
        self.assertEqual(saved["status"], "modified")
        self.assertEqual(original_path.read_text(encoding="utf-8"), initial["content"])
        with self.assertRaises(HTTPException) as conflict:
            self.actions["save_post"](folder, edit)
        self.assertEqual(conflict.exception.status_code, 409)

        published = self.actions["publish_post"](folder, PublishPost(version=saved["version"]))
        self.assertEqual(published["md_url"], initial["md_url"])
        self.assertEqual(original_path.read_text(encoding="utf-8"), newer_text)

    def test_discard_reopened_edit_restores_published_fields_and_file(self):
        folder = "Existing article"
        original_path = self.blogs / folder / "article.md"
        original_path.parent.mkdir()
        original = b"\xef\xbb\xbf# Existing article\r\n\r\nOriginal.\r\n"
        original_path.write_bytes(original)
        original_mtime = original_path.stat().st_mtime_ns
        self.columns = [
            {"id": "live", "name": "Published section", "posts": [folder]},
            {"id": "change", "name": "Draft section", "posts": []},
        ]
        initial = self.actions["get_post"](folder, Response())
        changed = {
            "title": "Draft title", "summary": "Changed summary", "column_id": "change",
            "content": "# Unpublished work\n\nThis draft must stay private.\n",
        }
        self.actions["save_post"](folder, SavePost(**changed, version=initial["version"]))
        reopened = self.actions["get_post"](folder, Response())
        self.assertEqual(reopened["status"], "modified")

        request = DiscardPost(version=reopened["version"])
        restored = self.actions["discard_post"](folder, request)
        self.assertEqual(restored["status"], "published")
        self.assertNotEqual(restored["version"], initial["version"])
        for key in ("title", "summary", "content", "md_url", "column_id", "published_at"):
            self.assertEqual(restored[key], initial[key])
        self.assertEqual(restored["summary"], "")
        self.assertEqual(self.columns[0]["posts"], [folder])
        self.assertEqual(self.columns[1]["posts"], [])
        self.assertEqual(original_path.read_bytes(), original)
        self.assertEqual(original_path.stat().st_mtime_ns, original_mtime)
        self.assertEqual(self.actions["discard_post"](folder, request), restored)

        later = self.actions["save_post"](folder, SavePost(**changed, version=restored["version"]))
        with self.assertRaises(HTTPException) as conflict:
            self.actions["discard_post"](folder, request)
        self.assertEqual(conflict.exception.status_code, 409)
        self.assertEqual(self.actions["get_post"](folder, Response()), later)

    def test_discard_restores_last_published_title_and_summary(self):
        draft = self.actions["create_post"](NewPost(title="Original path"))
        folder = draft["folder"]
        first = {"title": "Published title", "summary": "Published summary", "content": "# Published text\n"}
        saved = self.actions["save_post"](folder, SavePost(**first, version=draft["version"]))
        published = self.actions["publish_post"](folder, PublishPost(version=saved["version"]))
        changed = self.actions["save_post"](folder, SavePost(
            title="Another title", summary="", content="An unfinished draft.", version=published["version"],
        ))
        restored = self.actions["discard_post"](folder, DiscardPost(version=changed["version"]))
        self.assertEqual({key: restored[key] for key in first}, first)
        self.assertEqual(restored["md_url"], published["md_url"])

    def test_discard_unpublished_edit_restores_opening_draft(self):
        draft = self.actions["create_post"](NewPost(title="Work in progress"))
        folder = draft["folder"]
        baseline = DraftFields(title=draft["title"], summary="", content="Existing draft text.\n")
        self.actions["save_post"](folder, SavePost(**baseline.model_dump(), version=draft["version"]))
        opened = self.actions["get_post"](folder, Response())
        updated = self.actions["save_post"](folder, SavePost(
            title="Rename", summary="Draft summary", content="Text typed since opening.\n", version=opened["version"],
        ))

        with self.assertRaises(HTTPException) as conflict:
            self.actions["discard_post"](folder, DiscardPost(version=opened["version"], draft=baseline))
        self.assertEqual(conflict.exception.status_code, 409)

        request = DiscardPost(version=updated["version"], draft=baseline)
        restored = self.actions["discard_post"](folder, request)
        self.assertEqual(restored["status"], "draft")
        self.assertEqual(restored["content"], baseline.content)
        self.assertEqual(restored["title"], baseline.title)
        self.assertEqual(restored["summary"], "")
        self.assertEqual(self.actions["discard_post"](folder, request), restored)
        self.assertFalse((self.blogs / folder).exists())
