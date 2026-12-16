"""Unit and local integration tests for Snapora Desktop core."""

from __future__ import annotations

import csv
import http.server
import json
import sys
import tempfile
import threading
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from snapora_core import (  # noqa: E402
    BatchCompletionSummary,
    DesktopSettings,
    DownloadHistoryStore,
    DownloadTarget,
    LocalSnaporaBackend,
    QueueRunner,
    QueueStats,
    SnaporaApiError,
    auto_save_batch_reports,
    classify_and_canonicalize,
    clear_session_ledger,
    discover_profile,
    download_media_target,
    extract_links_from_text,
    filter_links,
    format_bytes,
    format_duration,
    generate_standard_filename,
    load_session_ledger,
    load_settings,
    merge_links,
    pick_media_targets,
    sanitize_filename,
    save_session_ledger,
    save_settings,
)

REPO_ROOT = Path(__file__).resolve().parent.parent


class TestExtractionAndCanonicalization(unittest.TestCase):
    def test_extracts_and_deduplicates_mixed_session_text(self) -> None:
        raw = """
        ======================================================================
         NEW INSTAGRAM SESSION: 05-12-2026 | 05:15:22 PM
        ======================================================================
        https://www.instagram.com/p/DgaqVwqzMZ9/?utm_source=ig_web_copy_link&knvt=1
        https://instagram.com/p/DgaqVwqzMZ9/
        https://www.instagram.com/reels/DgjGHZLyNXI/?igsh=abc),
        https://www.instagram.com/accounts/login/?next=/p/abc/
        https://www.redgifs.com/watch/AmazingRedArabianWildcat?from=embed
        https://v3.redgifs.com/watch/amazingredarabianwildcat
        """
        summary = extract_links_from_text(raw)
        self.assertEqual(summary.raw_count, 6)
        self.assertEqual(summary.duplicate_count, 2)
        self.assertEqual(summary.unsupported_count, 1)
        self.assertEqual(len(summary.links), 3)

        self.assertEqual(summary.links[0].platform, "instagram")
        self.assertEqual(summary.links[0].canonical_url, "https://www.instagram.com/p/DgaqVwqzMZ9/")
        self.assertEqual(summary.links[1].canonical_url, "https://www.instagram.com/reel/DgjGHZLyNXI/")
        self.assertEqual(summary.links[2].platform, "redgifs")
        self.assertEqual(summary.links[2].item_id, "amazingredarabianwildcat")

    def test_platform_filter_selects_only_requested_platform(self) -> None:
        raw = (
            "https://www.instagram.com/p/DgaqVwqzMZ9/\n"
            "https://www.redgifs.com/watch/tepidexcitingflicker\n"
            "https://www.pinterest.com/pin/99360735500167749/\n"
        )
        rg_only = extract_links_from_text(raw, platform_filter="redgifs")
        self.assertEqual([x.item_id for x in rg_only.links], ["tepidexcitingflicker"])

    def test_sanitize_filename_strips_windows_illegal_chars(self) -> None:
        self.assertEqual(sanitize_filename('a/b:c*d?"<>|e.mp4'), "a_b_c_d_e.mp4")

    def test_rejects_instagram_profile_and_non_media_urls(self) -> None:
        self.assertIsNone(classify_and_canonicalize("https://www.instagram.com/explore/"))
        self.assertIsNone(classify_and_canonicalize("https://www.instagram.com/some_creator/"))

    def test_filter_links_by_status_platform_and_keyword(self) -> None:
        summary = extract_links_from_text(
            "https://www.instagram.com/p/De9W6erE_qr/\n"
            "https://www.instagram.com/reel/Dfb-MtaBtU_/\n"
            "https://www.redgifs.com/watch/amazingredarabianwildcat\n"
        )
        summary.links[0].status = "completed"
        summary.links[0].note = "Saved 5 file(s) [@simrandalal27, image]"
        summary.links[1].status = "login_wall"
        summary.links[1].error_code = "LOGIN_WALL_ENCOUNTERED"
        summary.links[2].status = "completed"
        summary.links[2].note = "Saved 1 file(s) [HD Best]"

        completed = filter_links(summary.links, status_filter="completed")
        self.assertEqual([x.item_id for x in completed], ["De9W6erE_qr", "amazingredarabianwildcat"])

        ig_completed = filter_links(summary.links, status_filter="completed", platform_filter="instagram")
        self.assertEqual([x.item_id for x in ig_completed], ["De9W6erE_qr"])

        by_author = filter_links(summary.links, search_query="simrandalal27")
        self.assertEqual([x.item_id for x in by_author], ["De9W6erE_qr"])

        by_err = filter_links(summary.links, search_query="login_wall")
        self.assertEqual([x.item_id for x in by_err], ["Dfb-MtaBtU_"])


class TestResolutionAndQualitySelection(unittest.TestCase):
    def test_redgifs_defaults_to_hd_and_supports_alternate_qualities(self) -> None:
        payload = {
            "ok": True,
            "media": [
                {
                    "type": "video",
                    "url": "https://media.redgifs.com/Test-hd.mp4",
                    "filename": "user_test.mp4",
                    "downloadable": True,
                    "resolutions": [
                        {
                            "quality": "hd",
                            "label": "HD Best (1080x1920)",
                            "url": "https://media.redgifs.com/Test-hd.mp4",
                            "type": "video",
                            "filename": "user_test.mp4",
                            "isDefault": True,
                        },
                        {
                            "quality": "sd",
                            "label": "SD Mobile",
                            "url": "https://media.redgifs.com/Test-mobile.mp4",
                            "type": "video",
                            "filename": "user_test_sd.mp4",
                            "isDefault": False,
                        },
                        {
                            "quality": "poster",
                            "label": "Cover Image",
                            "url": "https://media.redgifs.com/Test-poster.jpg",
                            "type": "image",
                            "filename": "user_test_poster.jpg",
                            "isDefault": False,
                        },
                    ],
                }
            ],
        }
        hd = pick_media_targets(payload, "hd")
        self.assertEqual(len(hd), 1)
        self.assertEqual(hd[0].url, "https://media.redgifs.com/Test-hd.mp4")
        self.assertEqual(hd[0].filename, "user_test.mp4")

        sd = pick_media_targets(payload, "sd")
        self.assertEqual(sd[0].url, "https://media.redgifs.com/Test-mobile.mp4")
        self.assertEqual(sd[0].filename, "user_test_sd.mp4")

        # Falls back cleanly to default HD when requested quality is absent
        fallback = pick_media_targets(payload, "silent")
        self.assertEqual(fallback[0].url, "https://media.redgifs.com/Test-hd.mp4")

    def test_carousel_extracts_all_downloadable_slides_and_skips_preview_only(self) -> None:
        payload = {
            "ok": True,
            "carouselItems": [
                {"type": "image", "url": "https://cdn.example/1.jpg", "filename": "p_1.jpg", "downloadable": True},
                {"type": "video", "url": "https://cdn.example/2.mp4", "filename": "p_2.mp4", "downloadable": True},
            ],
        }
        targets = pick_media_targets(payload, "hd")
        self.assertEqual([t.filename for t in targets], ["p_1.jpg", "p_2.mp4"])

        preview_only = {"ok": True, "media": [{"type": "image", "downloadable": False, "filename": "x.jpg"}]}
        self.assertEqual(pick_media_targets(preview_only, "hd"), [])

    def test_instagram_carousel_uses_author_username_and_date_matching_web_ui(self) -> None:
        payload = {
            "ok": True,
            "provider": "public",
            "shortcode": "De9W6erE_qr",
            "canonicalUrl": "https://www.instagram.com/p/De9W6erE_qr/",
            "author": "simrandalal27",
            "takenAt": 1793020225,
            "carouselItems": [
                {
                    "id": "POLARIS_4016465548145392709",
                    "postId": "De9W6erE_qr",
                    "type": "image",
                    "url": "https://cdn.example/1.jpg",
                    "filename": "De9W6erE_qr_slide_1_POLARIS_4016465548145392709.jpg",
                    "carouselPosition": {"index": 1, "total": 2},
                    "downloadable": True,
                },
                {
                    "id": "POLARIS_4016465549110243740",
                    "postId": "De9W6erE_qr",
                    "type": "image",
                    "url": "https://cdn.example/2.jpg",
                    "filename": "De9W6erE_qr_slide_2_POLARIS_4016465549110243740.jpg",
                    "carouselPosition": {"index": 2, "total": 2},
                    "downloadable": True,
                },
            ],
        }
        targets = pick_media_targets(payload, "hd")
        self.assertEqual(
            [t.filename for t in targets],
            [
                "simrandalal27_2026-10-26_De9W6erE_qr_slide-01.jpg",
                "simrandalal27_2026-10-26_De9W6erE_qr_slide-02.jpg",
            ],
        )

    def test_generate_standard_filename_without_taken_at_uses_downloaded_timestamp_and_author(self) -> None:
        dl_time = datetime(2026, 12, 15, 16, 35, 43)
        name = generate_standard_filename(
            username="@simrandalal27",
            shortcode="De9W6erE_qr",
            taken_at=None,
            downloaded_at=dl_time,
            media_type="video",
        )
        self.assertEqual(name, "simrandalal27_downloaded_2026-12-15_163543_De9W6erE_qr.mp4")

        fallback = generate_standard_filename(
            username=None,
            shortcode="AbC123",
            taken_at=1793020225,
            media_type="image",
        )
        self.assertEqual(fallback, "instagram_user_2026-10-26_AbC123.jpg")


class _MockSnaporaHandler(http.server.BaseHTTPRequestHandler):
    rate_limit_once = True

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return

    def do_GET(self) -> None:  # noqa: N802
        if self.path.startswith("/api/health"):
            body = json.dumps({"ok": True}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path.startswith("/api/download"):
            data = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        self.send_response(404)
        self.end_headers()

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length", "0"))
        body = json.loads(self.rfile.read(length).decode("utf-8"))
        url = body.get("url", "")
        if self.path.startswith("/api/profile/discover"):
            if "private_user" in url:
                err = json.dumps({"ok": False, "error": {"code": "PRIVATE_ACCOUNT", "message": "Account is private"}}).encode("utf-8")
                self.send_response(403)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(err)))
                self.end_headers()
                self.wfile.write(err)
                return
            prof_payload = json.dumps(
                {
                    "ok": True,
                    "profile": {"username": "simrandalal27", "fullName": "Simran", "postsCount": 42, "followersCount": 1200},
                    "items": [
                        {"id": "1", "shortcode": "De9W6erE_qr", "url": "https://www.instagram.com/p/De9W6erE_qr/", "type": "carousel", "caption": "Post 1"},
                        {"id": "2", "shortcode": "DgjGHZLyNXI", "url": "https://www.instagram.com/reel/DgjGHZLyNXI/", "type": "video", "caption": "Reel 2"},
                    ],
                }
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(prof_payload)))
            self.end_headers()
            self.wfile.write(prof_payload)
            return
        if "Dfb-MtaBtU_" in url:
            err = json.dumps({"ok": False, "error": {"code": "LOGIN_WALL_ENCOUNTERED", "message": "Login required"}}).encode(
                "utf-8"
            )
            self.send_response(403)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(err)))
            self.end_headers()
            self.wfile.write(err)
            return

        ok_payload = json.dumps(
            {
                "ok": True,
                "media": [
                    {
                        "type": "video",
                        "url": "https://cdn.example/video.mp4",
                        "filename": "test_reel.mp4",
                        "downloadable": True,
                    }
                ],
            }
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(ok_payload)))
        self.end_headers()
        self.wfile.write(ok_payload)


class TestDownloadAndQueueRunner(unittest.TestCase):
    def test_atomic_download_and_skip_existing_plus_queue_runner(self) -> None:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockSnaporaHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{port}"

        try:
            with tempfile.TemporaryDirectory() as tmp:
                out_dir = Path(tmp)
                target = DownloadTarget(url="https://cdn.example/video.mp4", filename="sample.mp4", expected_type="video")
                saved_path, existed = download_media_target(base, target, out_dir, skip_existing=True)
                self.assertFalse(existed)
                self.assertTrue(saved_path.exists())
                self.assertFalse(out_dir.joinpath("sample.mp4.part").exists())

                _, existed_second = download_media_target(base, target, out_dir, skip_existing=True)
                self.assertTrue(existed_second)

                # Queue runner test with 1 downloadable link + 1 login wall link
                summary = extract_links_from_text(
                    "https://www.instagram.com/reel/DgjGHZLyNXI/\nhttps://www.instagram.com/reel/Dfb-MtaBtU_/\n"
                )
                done_event = threading.Event()
                runner = QueueRunner(
                    api_base=base,
                    links=summary.links,
                    output_dir=out_dir,
                    delay_seconds=0.2,
                    subfolder_per_platform=True,
                    on_done=lambda _stopped: done_event.set(),
                )
                runner.start()
                self.assertTrue(done_event.wait(timeout=10.0))
                self.assertEqual(summary.links[0].status, "completed")
                self.assertEqual(summary.links[0].files_saved, 1)
                self.assertTrue((out_dir / "instagram" / "test_reel.mp4").exists())
                self.assertEqual(summary.links[1].status, "login_wall")
        finally:
            server.shutdown()
            server.server_close()

    def test_profile_discovery_and_merge_links_deduplicates_queue(self) -> None:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockSnaporaHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{port}"

        try:
            res = discover_profile(base, "@simrandalal27")
            self.assertTrue(res["ok"])
            self.assertEqual(res["profile"]["username"], "simrandalal27")
            self.assertEqual(len(res["items"]), 2)

            with self.assertRaises(SnaporaApiError) as ctx:
                discover_profile(base, "@private_user")
            self.assertEqual(ctx.exception.code, "PRIVATE_ACCOUNT")

            existing = extract_links_from_text("https://www.instagram.com/p/De9W6erE_qr/").links
            discovered_urls = [it["url"] for it in res["items"]]
            merged, added = merge_links(existing, discovered_urls)
            self.assertEqual(added, 1)
            self.assertEqual([x.item_id for x in merged], ["De9W6erE_qr", "DgjGHZLyNXI"])
            self.assertEqual([x.index for x in merged], [1, 2])
        finally:
            server.shutdown()
            server.server_close()

    def test_auto_save_batch_reports_writes_csv_and_skipped_txt(self) -> None:
        summary = extract_links_from_text(
            "https://www.instagram.com/p/De9W6erE_qr/\nhttps://www.instagram.com/reel/Dfb-MtaBtU_/\n"
        )
        summary.links[0].status = "completed"
        summary.links[0].files_saved = 5
        summary.links[0].bytes_saved = 2800000
        summary.links[0].note = "Saved 5 file(s) [@simrandalal27]"
        summary.links[0].saved_files = ["C:/Downloads/slide-01.jpg", "C:/Downloads/slide-02.jpg"]
        summary.links[1].status = "login_wall"
        summary.links[1].error_code = "LOGIN_WALL_ENCOUNTERED"
        summary.links[1].note = "Login required"

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp)
            fixed_time = datetime(2026, 12, 16, 18, 30, 0)
            reports = auto_save_batch_reports(summary.links, out_dir, now=fixed_time)
            self.assertIn("csv", reports)
            self.assertIn("skipped_txt", reports)

            csv_path = reports["csv"]
            skipped_path = reports["skipped_txt"]
            self.assertTrue(csv_path.exists())
            self.assertTrue(skipped_path.exists())
            self.assertEqual(csv_path.name, "snapora_report_20261216_183000.csv")
            self.assertEqual(skipped_path.name, "snapora_skipped_20261216_183000.txt")

            with open(csv_path, encoding="utf-8", newline="") as handle:
                rows = list(csv.reader(handle))
            self.assertEqual(len(rows), 3)
            self.assertEqual(rows[0][0], "index")
            self.assertEqual(rows[1][2], "De9W6erE_qr")
            self.assertEqual(rows[2][6], "LOGIN_WALL_ENCOUNTERED")

            self.assertEqual(skipped_path.read_text(encoding="utf-8").strip(), "https://www.instagram.com/reel/Dfb-MtaBtU_/")

            # When all items completed, skipped_txt is omitted cleanly
            all_done = auto_save_batch_reports([summary.links[0]], out_dir, now=datetime(2026, 12, 16, 18, 30, 1))
            self.assertIn("csv", all_done)
            self.assertNotIn("skipped_txt", all_done)

    def test_local_snapora_backend_starts_and_stops_cleanly(self) -> None:
        backend_dist = REPO_ROOT / "backend" / "dist" / "index.js"
        if not backend_dist.exists():
            self.skipTest("backend/dist/index.js not built")
        backend = LocalSnaporaBackend(REPO_ROOT)
        try:
            url = backend.start(timeout_sec=15.0)
            self.assertTrue(backend.check_health(url))
        finally:
            backend.stop()
            self.assertFalse(backend.is_running())

    def test_settings_and_session_ledger_persistence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            state_dir = Path(tmp)
            cfg = DesktopSettings(
                mode="custom",
                custom_url="http://127.0.0.1:4100",
                output_dir="C:/Custom/Out",
                platform_filter="redgifs",
                quality="sd",
                delay_seconds=2.5,
                subfolder_per_platform=True,
                skip_existing=False,
                check_internet=False,
                track_history=True,
            )
            save_settings(cfg, state_dir)
            loaded = load_settings(state_dir)
            self.assertEqual(loaded, cfg)

            summary = extract_links_from_text(
                "https://www.instagram.com/p/De9W6erE_qr/\nhttps://www.redgifs.com/watch/amazingredarabianwildcat\n"
            )
            summary.links[0].status = "completed"
            summary.links[0].files_saved = 5
            summary.links[0].saved_files = ["C:/Custom/Out/a.jpg"]
            summary.links[1].status = "processing"  # interrupted mid-run
            save_session_ledger(summary.links, state_dir)

            restored = load_session_ledger(state_dir)
            self.assertEqual(len(restored), 2)
            self.assertEqual(restored[0].status, "completed")
            self.assertEqual(restored[0].saved_files, ["C:/Custom/Out/a.jpg"])
            self.assertEqual(restored[1].status, "pending")

            clear_session_ledger(state_dir)
            self.assertEqual(load_session_ledger(state_dir), [])

    def test_download_history_same_path_ignored_vs_moved_prompted_and_redownloaded(self) -> None:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockSnaporaHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{port}"

        try:
            with tempfile.TemporaryDirectory() as tmp:
                root_tmp = Path(tmp)
                state_dir = root_tmp / "state"
                dir_a = root_tmp / "downloads_a"
                dir_b = root_tmp / "downloads_b"
                history = DownloadHistoryStore(state_dir)

                # Pass 1: fresh download into dir_a
                s1 = extract_links_from_text("https://www.instagram.com/reel/DgjGHZLyNXI/")
                done1 = threading.Event()
                batches1: list[BatchCompletionSummary] = []
                r1 = QueueRunner(
                    api_base=base,
                    links=s1.links,
                    output_dir=dir_a,
                    delay_seconds=0.1,
                    history_store=history,
                    connectivity_fn=lambda: True,
                    on_batch_complete=batches1.append,
                    on_done=lambda _s: done1.set(),
                )
                r1.start()
                self.assertTrue(done1.wait(timeout=10.0))
                self.assertEqual(s1.links[0].status, "completed")
                self.assertTrue((dir_a / "test_reel.mp4").exists())
                self.assertGreater(s1.links[0].bytes_saved, 0)

                # Pass 2: same save path dir_a -> ignored without network call
                s2 = extract_links_from_text("https://www.instagram.com/reel/DgjGHZLyNXI/")
                done2 = threading.Event()
                batches2: list[BatchCompletionSummary] = []
                r2 = QueueRunner(
                    api_base="http://127.0.0.1:9",  # unreachable port proves 0 network calls made!
                    links=s2.links,
                    output_dir=dir_a,
                    delay_seconds=0.1,
                    history_store=history,
                    connectivity_fn=lambda: True,
                    on_batch_complete=batches2.append,
                    on_done=lambda _s: done2.set(),
                )
                r2.start()
                self.assertTrue(done2.wait(timeout=10.0))
                self.assertEqual(s2.links[0].status, "completed")
                self.assertEqual(len(batches2[0].same_path_ignored), 1)
                self.assertEqual(len(batches2[0].moved_or_missing), 0)

                # Pass 3: file moved/saved to new folder dir_b -> listed in moved_or_missing, not downloaded yet
                s3 = extract_links_from_text("https://www.instagram.com/reel/DgjGHZLyNXI/")
                done3 = threading.Event()
                batches3: list[BatchCompletionSummary] = []
                r3 = QueueRunner(
                    api_base="http://127.0.0.1:9",
                    links=s3.links,
                    output_dir=dir_b,
                    delay_seconds=0.1,
                    history_store=history,
                    connectivity_fn=lambda: True,
                    on_batch_complete=batches3.append,
                    on_done=lambda _s: done3.set(),
                )
                r3.start()
                self.assertTrue(done3.wait(timeout=10.0))
                self.assertEqual(s3.links[0].status, "already_downloaded")
                self.assertEqual(len(batches3[0].moved_or_missing), 1)
                self.assertFalse((dir_b / "test_reel.mp4").exists())

                # Pass 4: user confirms re-download with bypass_history_keys
                s3.links[0].status = "pending"
                done4 = threading.Event()
                r4 = QueueRunner(
                    api_base=base,
                    links=s3.links,
                    output_dir=dir_b,
                    delay_seconds=0.1,
                    history_store=history,
                    bypass_history_keys={s3.links[0].dedupe_key},
                    connectivity_fn=lambda: True,
                    on_done=lambda _s: done4.set(),
                )
                r4.start()
                self.assertTrue(done4.wait(timeout=10.0))
                self.assertEqual(s3.links[0].status, "completed")
                self.assertTrue((dir_b / "test_reel.mp4").exists())
        finally:
            server.shutdown()
            server.server_close()

    def test_profile_discovery_and_merge_links_deduplicates_queue(self) -> None:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockSnaporaHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{port}"

        try:
            res = discover_profile(base, "@simrandalal27")
            self.assertTrue(res["ok"])
            self.assertEqual(res["profile"]["username"], "simrandalal27")
            self.assertEqual(len(res["items"]), 2)

            with self.assertRaises(SnaporaApiError) as ctx:
                discover_profile(base, "@private_user")
            self.assertEqual(ctx.exception.code, "PRIVATE_ACCOUNT")

            existing = extract_links_from_text("https://www.instagram.com/p/De9W6erE_qr/").links
            discovered_urls = [it["url"] for it in res["items"]]
            merged, added = merge_links(existing, discovered_urls)
            self.assertEqual(added, 1)
            self.assertEqual([x.item_id for x in merged], ["De9W6erE_qr", "DgjGHZLyNXI"])
            self.assertEqual([x.index for x in merged], [1, 2])
        finally:
            server.shutdown()
            server.server_close()

    def test_auto_save_batch_reports_writes_csv_and_skipped_txt(self) -> None:
        summary = extract_links_from_text(
            "https://www.instagram.com/p/De9W6erE_qr/\nhttps://www.instagram.com/reel/Dfb-MtaBtU_/\n"
        )
        summary.links[0].status = "completed"
        summary.links[0].files_saved = 5
        summary.links[0].bytes_saved = 2800000
        summary.links[0].note = "Saved 5 file(s) [@simrandalal27]"
        summary.links[0].saved_files = ["C:/Downloads/slide-01.jpg", "C:/Downloads/slide-02.jpg"]
        summary.links[1].status = "login_wall"
        summary.links[1].error_code = "LOGIN_WALL_ENCOUNTERED"
        summary.links[1].note = "Login required"

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp)
            fixed_time = datetime(2026, 12, 16, 18, 30, 0)
            reports = auto_save_batch_reports(summary.links, out_dir, now=fixed_time)
            self.assertIn("csv", reports)
            self.assertIn("skipped_txt", reports)

            csv_path = reports["csv"]
            skipped_path = reports["skipped_txt"]
            self.assertTrue(csv_path.exists())
            self.assertTrue(skipped_path.exists())
            self.assertEqual(csv_path.name, "snapora_report_20261216_183000.csv")
            self.assertEqual(skipped_path.name, "snapora_skipped_20261216_183000.txt")

            with open(csv_path, encoding="utf-8", newline="") as handle:
                rows = list(csv.reader(handle))
            self.assertEqual(len(rows), 3)
            self.assertEqual(rows[0][0], "index")
            self.assertEqual(rows[1][2], "De9W6erE_qr")
            self.assertEqual(rows[2][6], "LOGIN_WALL_ENCOUNTERED")

            self.assertEqual(skipped_path.read_text(encoding="utf-8").strip(), "https://www.instagram.com/reel/Dfb-MtaBtU_/")

            # When all items completed, skipped_txt is omitted cleanly
            all_done = auto_save_batch_reports([summary.links[0]], out_dir, now=datetime(2026, 12, 16, 18, 30, 1))
            self.assertIn("csv", all_done)
            self.assertNotIn("skipped_txt", all_done)

    def test_offline_auto_pause_and_auto_resume_plus_stats_formatting(self) -> None:
        self.assertEqual(format_bytes(512), "512 B")
        self.assertEqual(format_bytes(1024 * 1024 * 2.5), "2.5 MB")
        self.assertEqual(format_duration(None), "--")
        self.assertEqual(format_duration(75), "~1m 15s")

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockSnaporaHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{port}"

        checks = iter([False, False, True, True, True])
        observed_stats: list[QueueStats] = []
        observed_logs: list[str] = []

        try:
            with tempfile.TemporaryDirectory() as tmp:
                out_dir = Path(tmp)
                summary = extract_links_from_text("https://www.instagram.com/reel/DgjGHZLyNXI/")
                done = threading.Event()
                runner = QueueRunner(
                    api_base=base,
                    links=summary.links,
                    output_dir=out_dir,
                    delay_seconds=0.1,
                    check_internet=True,
                    connectivity_fn=lambda: next(checks, True),
                    offline_poll_seconds=0.1,
                    on_stats=observed_stats.append,
                    on_log=observed_logs.append,
                    on_done=lambda _s: done.set(),
                )
                runner.start()
                self.assertTrue(done.wait(timeout=10.0))
                self.assertEqual(summary.links[0].status, "completed")
                self.assertTrue(any(st.offline_paused for st in observed_stats))
                self.assertFalse(observed_stats[-1].offline_paused)
                self.assertGreater(observed_stats[-1].bytes_downloaded, 0)
                self.assertTrue(any("resuming queue" in msg.lower() for msg in observed_logs))
        finally:
            server.shutdown()
            server.server_close()

    def test_profile_discovery_and_merge_links_deduplicates_queue(self) -> None:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockSnaporaHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{port}"

        try:
            res = discover_profile(base, "@simrandalal27")
            self.assertTrue(res["ok"])
            self.assertEqual(res["profile"]["username"], "simrandalal27")
            self.assertEqual(len(res["items"]), 2)

            with self.assertRaises(SnaporaApiError) as ctx:
                discover_profile(base, "@private_user")
            self.assertEqual(ctx.exception.code, "PRIVATE_ACCOUNT")

            existing = extract_links_from_text("https://www.instagram.com/p/De9W6erE_qr/").links
            discovered_urls = [it["url"] for it in res["items"]]
            merged, added = merge_links(existing, discovered_urls)
            self.assertEqual(added, 1)
            self.assertEqual([x.item_id for x in merged], ["De9W6erE_qr", "DgjGHZLyNXI"])
            self.assertEqual([x.index for x in merged], [1, 2])
        finally:
            server.shutdown()
            server.server_close()

    def test_auto_save_batch_reports_writes_csv_and_skipped_txt(self) -> None:
        summary = extract_links_from_text(
            "https://www.instagram.com/p/De9W6erE_qr/\nhttps://www.instagram.com/reel/Dfb-MtaBtU_/\n"
        )
        summary.links[0].status = "completed"
        summary.links[0].files_saved = 5
        summary.links[0].bytes_saved = 2800000
        summary.links[0].note = "Saved 5 file(s) [@simrandalal27]"
        summary.links[0].saved_files = ["C:/Downloads/slide-01.jpg", "C:/Downloads/slide-02.jpg"]
        summary.links[1].status = "login_wall"
        summary.links[1].error_code = "LOGIN_WALL_ENCOUNTERED"
        summary.links[1].note = "Login required"

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp)
            fixed_time = datetime(2026, 12, 16, 18, 30, 0)
            reports = auto_save_batch_reports(summary.links, out_dir, now=fixed_time)
            self.assertIn("csv", reports)
            self.assertIn("skipped_txt", reports)

            csv_path = reports["csv"]
            skipped_path = reports["skipped_txt"]
            self.assertTrue(csv_path.exists())
            self.assertTrue(skipped_path.exists())
            self.assertEqual(csv_path.name, "snapora_report_20261216_183000.csv")
            self.assertEqual(skipped_path.name, "snapora_skipped_20261216_183000.txt")

            with open(csv_path, encoding="utf-8", newline="") as handle:
                rows = list(csv.reader(handle))
            self.assertEqual(len(rows), 3)
            self.assertEqual(rows[0][0], "index")
            self.assertEqual(rows[1][2], "De9W6erE_qr")
            self.assertEqual(rows[2][6], "LOGIN_WALL_ENCOUNTERED")

            self.assertEqual(skipped_path.read_text(encoding="utf-8").strip(), "https://www.instagram.com/reel/Dfb-MtaBtU_/")

            # When all items completed, skipped_txt is omitted cleanly
            all_done = auto_save_batch_reports([summary.links[0]], out_dir, now=datetime(2026, 12, 16, 18, 30, 1))
            self.assertIn("csv", all_done)
            self.assertNotIn("skipped_txt", all_done)


if __name__ == "__main__":
    unittest.main()
