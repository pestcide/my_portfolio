import sqlite3
from collections import Counter
from pathlib import Path

from fastapi import HTTPException

from photo_variants import BACKFILL_SOURCES, backfill_photo_variants, read_photo_variants
from private_albums import PhotoAlbums


def discover_folders(albums):
    folders = set()
    for root in (albums.public, albums.private):
        if not root.is_dir():
            continue
        for directory in root.iterdir():
            if (directory.is_symlink() or not directory.is_dir() or directory.resolve().parent != root
                    or directory.name.startswith((".upload-", ".album-"))):
                continue
            if any(albums.safe_file(directory, name) for name in ("800.webp", "2400.webp")):
                folders.add(directory.name)
    return folders


def backfill(albums):
    report = {"public": Counter(), "private": Counter(), "skipped": 0, "errors": 0}
    with albums.locked():
        albums.read()
        folders = discover_folders(albums)

    for folder in sorted(folders):
        try:
            with albums.locked():
                public, private = albums.paths(folder)
                if public.is_dir() and private.is_dir():
                    report["errors"] += 1
                    continue
                if private.is_dir():
                    audience, directory = "private", private
                elif public.is_dir() and folder.casefold() not in albums.claimed_private(albums.read()):
                    audience, directory = "public", public
                else:
                    report["skipped"] += 1
                    continue

                totals = report[audience]
                totals["photos"] += 1
                added = backfill_photo_variants(directory)
                totals["variants"] += len(added)
                totals["updated"] += bool(added)
                totals["missing"] += len(BACKFILL_SOURCES.keys() - read_photo_variants(directory).keys())
        except (OSError, HTTPException, sqlite3.Error):
            report["errors"] += 1
    return report


def main():
    backend = Path(__file__).resolve().parent
    project = backend.parent
    try:
        albums = PhotoAlbums(project / "Media", backend / ".private-media", project / "Blogs")
        report = backfill(albums)
    except (OSError, HTTPException, sqlite3.Error, ValueError) as error:
        code = error.status_code if isinstance(error, HTTPException) else type(error).__name__
        print(f"Unable to read album storage ({code}).")
        return 1

    for audience in ("public", "private"):
        totals = report[audience]
        print(
            f"{audience}: photos={totals['photos']}, updated={totals['updated']}, "
            f"variants_added={totals['variants']}, variants_missing={totals['missing']}"
        )
    print(f"skipped={report['skipped']}, errors={report['errors']}")
    return int(bool(report["errors"] or report["public"]["missing"] or report["private"]["missing"]))


if __name__ == "__main__":
    raise SystemExit(main())
