from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase

from fastapi import HTTPException, Response

from blog_drafts import BlogDrafts, NewPost, PublishPost, SavePost


class BlogDraftTests(TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.blogs = root / "Blogs"
        self.blogs.mkdir()
        draft_store = BlogDrafts(self.blogs, root / "private", lambda: ([], set()), lambda columns: None)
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
