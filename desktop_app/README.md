# Snapora Desktop (Python Backup Frontend)

Standalone local desktop GUI built with Python standard library (`tkinter` + `urllib`) so you can process full `.txt` link files or public Instagram profiles directly on your PC even when cloud hosting is unavailable.

## Features
- **Zero-config local backend**: Automatically starts and manages an isolated local `backend/dist/index.js` instance on `127.0.0.1` (`DEFAULT_PROVIDER=public`) and shuts it down cleanly on exit, or connects to any custom backend URL.
- **Full `.txt` extraction & deduplication**: Load one or multiple `.txt` files (or paste text), strips tracking parameters/headers/comments, ignores non-media URLs, and removes duplicate shortcodes/IDs cleanly.
- **Profile Discovery bar**: Enter any `@username` or Instagram profile URL to discover accessible public posts/reels, filter by type (`video`, `image`, `carousel`), select entries, and add them directly to the queue without duplicates.
- **Web-consistent naming & quality selection**: Saves Instagram files using `{username}_{YYYY-MM-DD}_{shortcode}[_slide-NN].{ext}` matching the Snapora web app; defaults RedGIFs to **HD Best** with selectable `SD Mobile`, `Silent HD`, `Animated GIF`, and `Cover Image` tiers.
- **Live filtering, throughput & row actions**: Filter the queue by status, platform, or search keyword; view live Downloaded Size, Speed & ETA; double-click to open saved files or right-click for quick actions (`Open Saved File`, `Open URL`, `Copy URL`, `Retry`, `Remove`).
- **Offline resilience & resume**: Remembers settings and auto-saves a session ledger in `~/.snapora_desktop/` for instant resume; auto-pauses when internet disconnects and resumes automatically when back online.
- **Built-in duplicate history & auto-reports**: Avoids re-downloading files still present in the current save path, flags moved/missing previously downloaded links for post-batch review, and auto-saves timestamped CSV summary reports + skipped `.txt` lists under `_snapora_reports/`.

## Launch
Double-click `Launch_Snapora_Desktop.bat` in the repository root, or run:

```powershell
python desktop_app/snapora_desktop.py
```

## Run Tests
```powershell
python -m unittest discover -s desktop_app -p "test_*.py" -v
```
