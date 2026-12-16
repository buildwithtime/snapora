"""Snapora Desktop — Local Python GUI backup frontend for batch .txt media downloads."""

from __future__ import annotations

import os
import queue
import sys
import threading
import tkinter as tk
import webbrowser
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
from typing import Optional

from snapora_core import (
    DEFAULT_STATE_DIR,
    QUALITY_LABELS,
    BatchCompletionSummary,
    DesktopSettings,
    DownloadHistoryStore,
    ExtractionSummary,
    LocalSnaporaBackend,
    ParsedLink,
    QueueRunner,
    QueueStats,
    SnaporaApiError,
    auto_save_batch_reports,
    clear_session_ledger,
    discover_profile,
    extract_links_from_text,
    filter_links,
    format_bytes,
    format_duration,
    load_session_ledger,
    load_settings,
    merge_links,
    save_session_ledger,
    save_settings,
)

REPO_ROOT = Path(__file__).resolve().parent.parent


class SnaporaDesktopApp:
    """Tkinter desktop interface coordinating text-file link extraction and Snapora downloads."""

    def __init__(
        self,
        root: tk.Tk,
        *,
        state_dir: Path = DEFAULT_STATE_DIR,
        auto_start_backend: bool = True,
    ) -> None:
        self.root = root
        self.state_dir = Path(state_dir)
        self.history_store = DownloadHistoryStore(self.state_dir)

        self.root.title("Snapora Desktop — Local Batch Downloader (Backup Frontend)")
        self.root.geometry("1220x790")
        self.root.minsize(980, 660)
        self.root.configure(bg="#0f172a")

        self.ui_queue: queue.Queue = queue.Queue()
        self.backend = LocalSnaporaBackend(REPO_ROOT)
        self.runner: Optional[QueueRunner] = None
        self.links: list[ParsedLink] = []
        self.tree_rows: dict[int, str] = {}
        self._search_after_id: Optional[str] = None
        self._ledger_dirty = False
        self._last_stats: Optional[QueueStats] = None

        saved_cfg = load_settings(self.state_dir)
        default_downloads = saved_cfg.output_dir or str(Path.home() / "Downloads")

        self.mode_var = tk.StringVar(value=saved_cfg.mode if saved_cfg.mode in ("local", "custom") else "local")
        self.custom_url_var = tk.StringVar(value=saved_cfg.custom_url)
        self.backend_status_var = tk.StringVar(value="Starting local Snapora engine...")
        self.output_dir_var = tk.StringVar(value=default_downloads)
        self.platform_filter_var = tk.StringVar(value=saved_cfg.platform_filter)
        self.quality_var = tk.StringVar(value=saved_cfg.quality if saved_cfg.quality in QUALITY_LABELS else "hd")
        self.delay_var = tk.DoubleVar(value=saved_cfg.delay_seconds)
        self.subfolder_var = tk.BooleanVar(value=saved_cfg.subfolder_per_platform)
        self.skip_existing_var = tk.BooleanVar(value=saved_cfg.skip_existing)
        self.check_internet_var = tk.BooleanVar(value=saved_cfg.check_internet)
        self.track_history_var = tk.BooleanVar(value=saved_cfg.track_history)
        self.auto_save_reports_var = tk.BooleanVar(value=saved_cfg.auto_save_reports)
        self.profile_query_var = tk.StringVar(value="")

        self.view_status_var = tk.StringVar(value="all")
        self.view_platform_var = tk.StringVar(value="all")
        self.search_query_var = tk.StringVar(value="")
        self.filter_count_var = tk.StringVar(value="Showing 0 / 0")
        self.extract_stats_var = tk.StringVar(value="No links extracted yet. Load a .txt file or paste URLs.")
        self.progress_stats_var = tk.StringVar(
            value="Queued: 0 | Completed: 0 | Files Saved: 0 | Login/Gated: 0 | Preview Only: 0 | Failed: 0"
        )
        self.throughput_stats_var = tk.StringVar(
            value="Downloaded: 0 B | Speed: --/s | ETA: -- | History Ignored: 0 | Moved/Missing: 0 | Net: Online"
        )

        self._setup_styles()
        self._build_layout()
        self._restore_session_if_available()
        self.root.protocol("WM_DELETE_WINDOW", self._on_close)
        self.root.after(100, self._poll_ui_queue)
        if auto_start_backend:
            self._start_or_check_backend()

    def _setup_styles(self) -> None:
        style = ttk.Style()
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass

        style.configure("TFrame", background="#0f172a")
        style.configure("Card.TFrame", background="#1e293b", relief="flat")
        style.configure("TLabel", background="#0f172a", foreground="#e2e8f0", font=("Segoe UI", 10))
        style.configure("Card.TLabel", background="#1e293b", foreground="#e2e8f0", font=("Segoe UI", 10))
        style.configure("Muted.TLabel", background="#1e293b", foreground="#94a3b8", font=("Segoe UI", 9))
        style.configure("Header.TLabel", background="#0f172a", foreground="#f8fafc", font=("Segoe UI", 15, "bold"))
        style.configure("TCheckbutton", background="#1e293b", foreground="#e2e8f0", font=("Segoe UI", 9))
        style.configure("TRadiobutton", background="#1e293b", foreground="#e2e8f0", font=("Segoe UI", 9))

        style.configure(
            "Treeview",
            background="#0b1220",
            foreground="#e2e8f0",
            fieldbackground="#0b1220",
            rowheight=25,
            font=("Segoe UI", 9),
        )
        style.configure(
            "Treeview.Heading",
            background="#1e293b",
            foreground="#f8fafc",
            font=("Segoe UI", 9, "bold"),
        )
        style.map("Treeview", background=[("selected", "#334155")])

    def _build_layout(self) -> None:
        outer = ttk.Frame(self.root, padding=12)
        outer.pack(fill=tk.BOTH, expand=True)

        # Header + Backend Status
        header = ttk.Frame(outer)
        header.pack(fill=tk.X, pady=(0, 8))
        ttk.Label(header, text="Snapora Desktop", style="Header.TLabel").pack(side=tk.LEFT)
        ttk.Label(
            header,
            text="  Offline-Resilient Batch Downloader (Instagram • RedGIFs • Pinterest • TikTok • YouTube)",
            foreground="#94a3b8",
        ).pack(side=tk.LEFT, padx=(6, 0))

        self.status_badge = tk.Label(
            header,
            textvariable=self.backend_status_var,
            bg="#1e293b",
            fg="#38bdf8",
            font=("Segoe UI", 9, "bold"),
            padx=10,
            pady=4,
        )
        self.status_badge.pack(side=tk.RIGHT)

        # Backend & Folder Configuration Card
        cfg_card = ttk.Frame(outer, style="Card.TFrame", padding=10)
        cfg_card.pack(fill=tk.X, pady=(0, 8))

        row1 = ttk.Frame(cfg_card, style="Card.TFrame")
        row1.pack(fill=tk.X, pady=(0, 6))
        ttk.Radiobutton(
            row1,
            text="Auto Local Snapora Engine",
            variable=self.mode_var,
            value="local",
            command=self._on_mode_change,
        ).pack(side=tk.LEFT, padx=(0, 12))
        ttk.Radiobutton(
            row1,
            text="Custom Backend URL:",
            variable=self.mode_var,
            value="custom",
            command=self._on_mode_change,
        ).pack(side=tk.LEFT, padx=(0, 6))
        self.custom_url_entry = tk.Entry(
            row1,
            textvariable=self.custom_url_var,
            width=34,
            bg="#0f172a",
            fg="#e2e8f0",
            insertbackground="#e2e8f0",
            relief=tk.FLAT,
            font=("Segoe UI", 9),
        )
        self.custom_url_entry.pack(side=tk.LEFT, padx=(0, 8), ipady=3)
        self.custom_url_entry.configure(state="disabled")
        self._btn(row1, "Connect / Check", self._start_or_check_backend, bg="#334155").pack(side=tk.LEFT, padx=(0, 16))

        ttk.Label(row1, text="Save To:", style="Card.TLabel").pack(side=tk.LEFT, padx=(0, 6))
        tk.Entry(
            row1,
            textvariable=self.output_dir_var,
            width=30,
            bg="#0f172a",
            fg="#e2e8f0",
            insertbackground="#e2e8f0",
            relief=tk.FLAT,
            font=("Segoe UI", 9),
        ).pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(0, 6), ipady=3)
        self._btn(row1, "Browse...", self._choose_output_dir, bg="#334155").pack(side=tk.LEFT, padx=(0, 4))
        self._btn(row1, "Open Folder", self._open_output_dir, bg="#334155").pack(side=tk.LEFT)

        # Input Text / File Card
        input_card = ttk.Frame(outer, style="Card.TFrame", padding=10)
        input_card.pack(fill=tk.X, pady=(0, 8))

        in_top = ttk.Frame(input_card, style="Card.TFrame")
        in_top.pack(fill=tk.X, pady=(0, 6))
        self._btn(in_top, "Load .txt File(s)...", self._load_txt_files, bg="#2563eb").pack(side=tk.LEFT, padx=(0, 6))
        self._btn(in_top, "Append .txt File(s)...", lambda: self._load_txt_files(append=True), bg="#334155").pack(
            side=tk.LEFT, padx=(0, 6)
        )
        self._btn(in_top, "Paste Clipboard", self._paste_clipboard, bg="#334155").pack(side=tk.LEFT, padx=(0, 6))
        self._btn(in_top, "Clear Input", self._clear_input, bg="#334155").pack(side=tk.LEFT, padx=(0, 12))
        ttk.Label(in_top, textvariable=self.extract_stats_var, style="Muted.TLabel").pack(side=tk.LEFT)

        prof_row = ttk.Frame(input_card, style="Card.TFrame")
        prof_row.pack(fill=tk.X, pady=(0, 6))
        ttk.Label(prof_row, text="Profile Discovery (@user or Instagram URL):", style="Card.TLabel").pack(
            side=tk.LEFT, padx=(0, 6)
        )
        prof_entry = tk.Entry(
            prof_row,
            textvariable=self.profile_query_var,
            width=36,
            bg="#0f172a",
            fg="#e2e8f0",
            insertbackground="#38bdf8",
            relief=tk.FLAT,
            font=("Segoe UI", 9),
        )
        prof_entry.pack(side=tk.LEFT, padx=(0, 8), ipady=3)
        prof_entry.bind("<Return>", lambda _evt: self._discover_profile_clicked())
        self.discover_btn = self._btn(prof_row, "Discover Profile", self._discover_profile_clicked, bg="#7c3aed")
        self.discover_btn.pack(side=tk.LEFT, padx=(0, 10))
        ttk.Label(
            prof_row,
            text="Pulls public profile posts into the queue without duplicating existing links.",
            style="Muted.TLabel",
        ).pack(side=tk.LEFT)

        self.input_text = tk.Text(
            input_card,
            height=5,
            bg="#0b1220",
            fg="#e2e8f0",
            insertbackground="#38bdf8",
            relief=tk.FLAT,
            font=("Consolas", 9),
            wrap=tk.NONE,
        )
        self.input_text.pack(fill=tk.X)

        # Queue Options & Action Controls
        ctrl_card = ttk.Frame(outer, style="Card.TFrame", padding=10)
        ctrl_card.pack(fill=tk.X, pady=(0, 8))

        opts_row = ttk.Frame(ctrl_card, style="Card.TFrame")
        opts_row.pack(fill=tk.X, pady=(0, 8))

        ttk.Label(opts_row, text="Platform:", style="Card.TLabel").pack(side=tk.LEFT, padx=(0, 4))
        plat_box = ttk.Combobox(
            opts_row,
            textvariable=self.platform_filter_var,
            values=("all", "instagram", "redgifs", "pinterest", "tiktok", "youtube"),
            state="readonly",
            width=12,
        )
        plat_box.pack(side=tk.LEFT, padx=(0, 12))

        ttk.Label(opts_row, text="Quality:", style="Card.TLabel").pack(side=tk.LEFT, padx=(0, 4))
        self.quality_display_map = {v: k for k, v in QUALITY_LABELS.items()}
        self.quality_combo = ttk.Combobox(
            opts_row,
            values=list(QUALITY_LABELS.values()),
            state="readonly",
            width=18,
        )
        self.quality_combo.set(QUALITY_LABELS.get(self.quality_var.get(), QUALITY_LABELS["hd"]))
        self.quality_combo.bind("<<ComboboxSelected>>", self._on_quality_change)
        self.quality_combo.pack(side=tk.LEFT, padx=(0, 12))

        ttk.Label(opts_row, text="Delay (s):", style="Card.TLabel").pack(side=tk.LEFT, padx=(0, 4))
        tk.Spinbox(
            opts_row,
            from_=0.5,
            to=15.0,
            increment=0.5,
            textvariable=self.delay_var,
            width=5,
            bg="#0f172a",
            fg="#e2e8f0",
            relief=tk.FLAT,
        ).pack(side=tk.LEFT, padx=(0, 12))

        ttk.Checkbutton(opts_row, text="Subfolder per platform", variable=self.subfolder_var).pack(
            side=tk.LEFT, padx=(0, 8)
        )
        ttk.Checkbutton(opts_row, text="Skip existing files", variable=self.skip_existing_var).pack(
            side=tk.LEFT, padx=(0, 8)
        )
        ttk.Checkbutton(opts_row, text="Auto-pause if offline", variable=self.check_internet_var).pack(
            side=tk.LEFT, padx=(0, 8)
        )
        ttk.Checkbutton(opts_row, text="Avoid repeat downloads", variable=self.track_history_var).pack(
            side=tk.LEFT, padx=(0, 8)
        )
        ttk.Checkbutton(opts_row, text="Auto-save CSV & skipped report", variable=self.auto_save_reports_var).pack(
            side=tk.LEFT
        )

        btns_row = ttk.Frame(ctrl_card, style="Card.TFrame")
        btns_row.pack(fill=tk.X)
        self._btn(btns_row, "1. Extract & Deduplicate Links", self._extract_links, bg="#0284c7").pack(
            side=tk.LEFT, padx=(0, 8)
        )
        self.start_btn = self._btn(btns_row, "2. Start Download", self._start_queue, bg="#16a34a")
        self.start_btn.pack(side=tk.LEFT, padx=(0, 6))
        self.pause_btn = self._btn(btns_row, "Pause", self._toggle_pause, bg="#d97706")
        self.pause_btn.pack(side=tk.LEFT, padx=(0, 6))
        self.pause_btn.configure(state="disabled")
        self.stop_btn = self._btn(btns_row, "Stop", self._stop_queue, bg="#dc2626")
        self.stop_btn.pack(side=tk.LEFT, padx=(0, 12))
        self.stop_btn.configure(state="disabled")

        self._btn(btns_row, "Retry Non-Completed", self._retry_incomplete, bg="#334155").pack(side=tk.LEFT, padx=(0, 6))
        self._btn(btns_row, "Export Skipped (.txt)", self._export_skipped_txt, bg="#475569").pack(
            side=tk.LEFT, padx=(0, 6)
        )
        self._btn(btns_row, "Clear History", self._clear_download_history, bg="#475569").pack(side=tk.LEFT)

        # Progress, Size, Speed & ETA Bar
        prog_row = ttk.Frame(outer)
        prog_row.pack(fill=tk.X, pady=(0, 6))
        self.progress_bar = ttk.Progressbar(prog_row, mode="determinate", maximum=100)
        self.progress_bar.pack(fill=tk.X, pady=(0, 4))
        ttk.Label(prog_row, textvariable=self.progress_stats_var, foreground="#cbd5e1").pack(anchor=tk.W)
        ttk.Label(
            prog_row,
            textvariable=self.throughput_stats_var,
            foreground="#38bdf8",
            font=("Segoe UI", 9, "bold"),
        ).pack(anchor=tk.W)

        # Queue Table + Live Filter Bar + Log Panes
        paned = tk.PanedWindow(outer, orient=tk.VERTICAL, bg="#0f172a", sashwidth=5, bd=0)
        paned.pack(fill=tk.BOTH, expand=True)

        table_container = ttk.Frame(paned)

        filter_bar = ttk.Frame(table_container, style="Card.TFrame", padding=(8, 6))
        filter_bar.pack(fill=tk.X, pady=(0, 4))

        ttk.Label(filter_bar, text="Filter Status:", style="Card.TLabel").pack(side=tk.LEFT, padx=(0, 4))
        status_filter_box = ttk.Combobox(
            filter_bar,
            textvariable=self.view_status_var,
            values=(
                "all",
                "pending",
                "processing",
                "offline",
                "completed",
                "already_downloaded",
                "login_wall",
                "preview_only",
                "rate_limited",
                "failed",
            ),
            state="readonly",
            width=16,
        )
        status_filter_box.bind("<<ComboboxSelected>>", self._on_filter_change)
        status_filter_box.pack(side=tk.LEFT, padx=(0, 10))

        ttk.Label(filter_bar, text="Platform:", style="Card.TLabel").pack(side=tk.LEFT, padx=(0, 4))
        view_plat_box = ttk.Combobox(
            filter_bar,
            textvariable=self.view_platform_var,
            values=("all", "instagram", "redgifs", "pinterest", "tiktok", "youtube"),
            state="readonly",
            width=11,
        )
        view_plat_box.bind("<<ComboboxSelected>>", self._on_filter_change)
        view_plat_box.pack(side=tk.LEFT, padx=(0, 10))

        ttk.Label(filter_bar, text="Search:", style="Card.TLabel").pack(side=tk.LEFT, padx=(0, 4))
        search_entry = tk.Entry(
            filter_bar,
            textvariable=self.search_query_var,
            width=26,
            bg="#0f172a",
            fg="#e2e8f0",
            insertbackground="#38bdf8",
            relief=tk.FLAT,
            font=("Segoe UI", 9),
        )
        search_entry.pack(side=tk.LEFT, padx=(0, 8), ipady=3)
        self.search_query_var.trace_add("write", lambda *_args: self._schedule_filter_refresh())

        self._btn(filter_bar, "Reset Filter", self._reset_filters, bg="#334155").pack(side=tk.LEFT, padx=(0, 6))
        self._btn(filter_bar, "Export Filtered (.txt)", self._export_filtered_txt, bg="#475569").pack(side=tk.LEFT)
        ttk.Label(filter_bar, textvariable=self.filter_count_var, style="Muted.TLabel").pack(side=tk.RIGHT)

        table_frame = ttk.Frame(table_container)
        table_frame.pack(fill=tk.BOTH, expand=True)
        cols = ("idx", "platform", "status", "files", "note", "url")
        self.tree = ttk.Treeview(table_frame, columns=cols, show="headings", selectmode="browse")
        self.tree.heading("idx", text="#")
        self.tree.heading("platform", text="Platform")
        self.tree.heading("status", text="Status")
        self.tree.heading("files", text="Files")
        self.tree.heading("note", text="Quality / Result")
        self.tree.heading("url", text="URL")

        self.tree.column("idx", width=48, anchor=tk.CENTER, stretch=False)
        self.tree.column("platform", width=95, anchor=tk.CENTER, stretch=False)
        self.tree.column("status", width=128, anchor=tk.CENTER, stretch=False)
        self.tree.column("files", width=55, anchor=tk.CENTER, stretch=False)
        self.tree.column("note", width=430)
        self.tree.column("url", width=395)

        self.tree.tag_configure("completed", foreground="#4ade80")
        self.tree.tag_configure("processing", foreground="#38bdf8")
        self.tree.tag_configure("offline", foreground="#38bdf8")
        self.tree.tag_configure("already_downloaded", foreground="#a78bfa")
        self.tree.tag_configure("login_wall", foreground="#fbbf24")
        self.tree.tag_configure("preview_only", foreground="#f59e0b")
        self.tree.tag_configure("rate_limited", foreground="#fb923c")
        self.tree.tag_configure("failed", foreground="#f87171")
        self.tree.tag_configure("pending", foreground="#94a3b8")

        self.tree.bind("<Double-1>", self._on_row_double_click)
        self.tree.bind("<Button-3>", self._on_row_right_click)

        self.row_menu = tk.Menu(
            self.root,
            tearoff=0,
            bg="#1e293b",
            fg="#f8fafc",
            activebackground="#334155",
            activeforeground="#ffffff",
        )
        self.row_menu.add_command(label="Open Saved File / Folder", command=self._ctx_open_saved_file)
        self.row_menu.add_command(label="Open URL in Browser", command=self._ctx_open_url)
        self.row_menu.add_command(label="Copy URL", command=self._ctx_copy_url)
        self.row_menu.add_separator()
        self.row_menu.add_command(label="Retry This Link", command=self._ctx_retry_row)
        self.row_menu.add_command(label="Remove Selected Row", command=self._ctx_remove_row)

        if self.mode_var.get() == "custom":
            self.custom_url_entry.configure(state="normal")

        ysb = ttk.Scrollbar(table_frame, orient=tk.VERTICAL, command=self.tree.yview)
        self.tree.configure(yscrollcommand=ysb.set)
        self.tree.pack(side=tk.LEFT, fill=tk.BOTH, expand=True)
        ysb.pack(side=tk.RIGHT, fill=tk.Y)
        paned.add(table_container, minsize=240)

        log_frame = ttk.Frame(paned, style="Card.TFrame", padding=6)
        ttk.Label(log_frame, text="Activity Log", style="Muted.TLabel").pack(anchor=tk.W)
        self.log_text = tk.Text(
            log_frame,
            height=6,
            bg="#0b1220",
            fg="#cbd5e1",
            relief=tk.FLAT,
            font=("Consolas", 9),
            state="disabled",
        )
        self.log_text.pack(fill=tk.BOTH, expand=True, pady=(4, 0))
        paned.add(log_frame, minsize=100)

    def _btn(self, parent: tk.Misc, text: str, cmd: object, bg: str = "#334155") -> tk.Button:
        return tk.Button(
            parent,
            text=text,
            command=cmd,  # type: ignore[arg-type]
            bg=bg,
            fg="#ffffff",
            activebackground="#475569",
            activeforeground="#ffffff",
            relief=tk.FLAT,
            padx=10,
            pady=4,
            font=("Segoe UI", 9, "bold"),
            cursor="hand2",
        )

    def _on_quality_change(self, _evt: object = None) -> None:
        label = self.quality_combo.get()
        self.quality_var.set(self.quality_display_map.get(label, "hd"))

    def _on_mode_change(self) -> None:
        is_custom = self.mode_var.get() == "custom"
        self.custom_url_entry.configure(state="normal" if is_custom else "disabled")
        self._start_or_check_backend()

    def _active_api_base(self) -> str:
        if self.mode_var.get() == "custom":
            return self.custom_url_var.get().strip().rstrip("/")
        return self.backend.base_url

    def _start_or_check_backend(self) -> None:
        mode = self.mode_var.get()
        if mode == "custom":
            url = self.custom_url_var.get().strip().rstrip("/")
            self.backend_status_var.set(f"Checking {url}...")
            self.status_badge.configure(fg="#38bdf8")

            def check() -> None:
                ok = self.backend.check_health(url)
                self.ui_queue.put(("backend_status", ok, f"Connected: {url}" if ok else f"Unreachable: {url}"))

            threading.Thread(target=check, daemon=True).start()
            return

        self.backend_status_var.set("Starting local Snapora backend...")
        self.status_badge.configure(fg="#38bdf8")

        def boot() -> None:
            try:
                base = self.backend.start()
                self.ui_queue.put(("backend_status", True, f"Local Engine Ready ({base})"))
                self.ui_queue.put(("log", f"Local Snapora backend ready at {base}"))
            except Exception as exc:
                self.ui_queue.put(("backend_status", False, f"Local Engine Error"))
                self.ui_queue.put(("log", f"ERROR starting local backend: {exc}"))

        threading.Thread(target=boot, daemon=True).start()

    def _choose_output_dir(self) -> None:
        picked = filedialog.askdirectory(initialdir=self.output_dir_var.get() or str(Path.home()))
        if picked:
            self.output_dir_var.set(picked)

    def _open_output_dir(self) -> None:
        path = Path(self.output_dir_var.get())
        path.mkdir(parents=True, exist_ok=True)
        if sys.platform == "win32":
            os.startfile(str(path))  # type: ignore[attr-defined]

    def _load_txt_files(self, append: bool = False) -> None:
        paths = filedialog.askopenfilenames(
            title="Select link text file(s)",
            filetypes=[("Text files", "*.txt"), ("All files", "*.*")],
        )
        if not paths:
            return
        chunks = []
        for p in paths:
            try:
                chunks.append(Path(p).read_text(encoding="utf-8", errors="replace"))
            except OSError as exc:
                messagebox.showerror("File Read Error", f"Could not read {p}:\n{exc}")
                return
        combined = "\n".join(chunks)
        if not append:
            self.input_text.delete("1.0", tk.END)
        else:
            existing = self.input_text.get("1.0", tk.END).strip()
            if existing:
                combined = "\n" + combined
        self.input_text.insert(tk.END, combined)
        self._log(f"Loaded {len(paths)} file(s): {', '.join(Path(p).name for p in paths)}")
        self._extract_links()

    def _paste_clipboard(self) -> None:
        try:
            clip = self.root.clipboard_get()
        except tk.TclError:
            return
        self.input_text.insert(tk.END, ("\n" if self.input_text.get("1.0", tk.END).strip() else "") + clip)
        self._extract_links()

    def _clear_input(self) -> None:
        if self.runner is not None:
            messagebox.showinfo("Queue Active", "Stop the active download queue before clearing links.")
            return
        self.input_text.delete("1.0", tk.END)
        self.links = []
        clear_session_ledger(self.state_dir)
        self._render_table()
        self.extract_stats_var.set("Cleared.")
        self._update_stats()

    def _extract_links(self) -> None:
        if self.runner is not None:
            messagebox.showinfo("Queue Active", "Stop the active download queue before re-extracting links.")
            return
        raw = self.input_text.get("1.0", tk.END)
        summary: ExtractionSummary = extract_links_from_text(raw, platform_filter=self.platform_filter_var.get())
        self.links = summary.links
        self.extract_stats_var.set(
            f"Unique: {len(summary.links)} | Raw URLs: {summary.raw_count} | "
            f"Duplicates skipped: {summary.duplicate_count} | Non-media ignored: {summary.unsupported_count}"
        )
        self._render_table()
        self._update_stats()
        if self.links:
            save_session_ledger(self.links, self.state_dir)
        self._log(f"Extracted {len(summary.links)} unique supported link(s) from {summary.raw_count} raw URL(s).")

    def _restore_session_if_available(self) -> None:
        restored = load_session_ledger(self.state_dir)
        if not restored:
            return
        self.links = restored
        self._render_table()
        self._update_stats()
        pending_cnt = sum(1 for x in restored if x.status != "completed")
        self.extract_stats_var.set(
            f"Restored previous session: {len(restored)} link(s) ({pending_cnt} pending/remaining)."
        )
        self._log(f"Auto-resumed session ledger: {len(restored)} item(s) loaded ({pending_cnt} not yet completed).")

    def _persist_settings(self) -> None:
        try:
            delay_val = float(self.delay_var.get())
        except (tk.TclError, ValueError):
            delay_val = 1.8
        save_settings(
            DesktopSettings(
                mode=self.mode_var.get(),
                custom_url=self.custom_url_var.get().strip() or "http://127.0.0.1:3001",
                output_dir=self.output_dir_var.get().strip(),
                platform_filter=self.platform_filter_var.get(),
                quality=self.quality_var.get(),
                delay_seconds=delay_val,
                subfolder_per_platform=self.subfolder_var.get(),
                skip_existing=self.skip_existing_var.get(),
                check_internet=self.check_internet_var.get(),
                track_history=self.track_history_var.get(),
                auto_save_reports=self.auto_save_reports_var.get(),
            ),
            self.state_dir,
        )

    def _discover_profile_clicked(self) -> None:
        query = self.profile_query_var.get().strip()
        if not query:
            messagebox.showinfo("Profile Required", "Enter an Instagram @username or profile URL first.")
            return
        try:
            api_base = self._active_api_base()
        except RuntimeError:
            messagebox.showwarning("Backend Not Ready", "Wait for the local Snapora engine to finish starting.")
            return
        if not self.backend.check_health(api_base):
            messagebox.showerror("Backend Unreachable", f"Snapora backend is not responding at {api_base}.")
            return

        self.discover_btn.configure(state="disabled", text="Discovering...")
        self._log(f"Discovering public profile: {query} ...")

        def fetch_profile() -> None:
            try:
                res = discover_profile(api_base, query)
                self.ui_queue.put(("profile_result", True, res))
            except SnaporaApiError as err:
                self.ui_queue.put(("profile_result", False, f"{err.code}: {err.message}"))
            except Exception as exc:
                self.ui_queue.put(("profile_result", False, str(exc)))

        threading.Thread(target=fetch_profile, daemon=True).start()

    def _show_profile_discovery_dialog(self, data: dict) -> None:
        profile = data.get("profile") or {}
        items = data.get("items") or []
        username = profile.get("username") or self.profile_query_var.get().strip().lstrip("@")
        if not items:
            messagebox.showinfo("No Public Media", f"Profile '@{username}' returned 0 accessible public items.")
            return

        dlg = tk.Toplevel(self.root)
        dlg.title(f"Profile Discovery — @{username}")
        dlg.geometry("820x520")
        dlg.configure(bg="#0f172a")
        dlg.transient(self.root)
        dlg.grab_set()

        followers = profile.get("followersCount")
        posts_total = profile.get("postsCount")
        meta_bits = [f"@{username}"]
        if profile.get("fullName"):
            meta_bits.append(str(profile["fullName"]))
        if isinstance(posts_total, int):
            meta_bits.append(f"Posts: {posts_total}")
        if isinstance(followers, int):
            meta_bits.append(f"Followers: {followers:,}")
        meta_bits.append(f"Loaded: {len(items)}")

        ttk.Label(
            dlg,
            text=" • ".join(meta_bits),
            font=("Segoe UI", 11, "bold"),
            foreground="#f8fafc",
        ).pack(anchor=tk.W, padx=14, pady=(12, 6))

        type_var = tk.StringVar(value="all")
        top_bar = ttk.Frame(dlg, style="Card.TFrame", padding=(8, 6))
        top_bar.pack(fill=tk.X, padx=14, pady=(0, 8))
        ttk.Label(top_bar, text="Filter Type:", style="Card.TLabel").pack(side=tk.LEFT, padx=(0, 6))
        type_box = ttk.Combobox(
            top_bar,
            textvariable=type_var,
            values=("all", "video", "image", "carousel"),
            state="readonly",
            width=12,
        )
        type_box.pack(side=tk.LEFT, padx=(0, 10))

        tree_wrap = ttk.Frame(dlg)
        tree_wrap.pack(fill=tk.BOTH, expand=True, padx=14, pady=(0, 10))
        tree = ttk.Treeview(
            tree_wrap,
            columns=("idx", "type", "shortcode", "caption", "url"),
            show="headings",
            selectmode="extended",
        )
        tree.heading("idx", text="#")
        tree.heading("type", text="Type")
        tree.heading("shortcode", text="Post")
        tree.heading("caption", text="Caption")
        tree.heading("url", text="URL")
        tree.column("idx", width=42, anchor=tk.CENTER, stretch=False)
        tree.column("type", width=85, anchor=tk.CENTER, stretch=False)
        tree.column("shortcode", width=120, stretch=False)
        tree.column("caption", width=310)
        tree.column("url", width=220)
        ysb = ttk.Scrollbar(tree_wrap, orient=tk.VERTICAL, command=tree.yview)
        tree.configure(yscrollcommand=ysb.set)
        tree.pack(side=tk.LEFT, fill=tk.BOTH, expand=True)
        ysb.pack(side=tk.RIGHT, fill=tk.Y)

        def populate(_evt: object = None) -> None:
            tree.delete(*tree.get_children())
            wanted = type_var.get()
            for idx, entry in enumerate(items, start=1):
                item_type = str(entry.get("type") or "image")
                if wanted != "all" and item_type != wanted:
                    continue
                cap = str(entry.get("caption") or "").replace("\n", " ")[:90]
                iid = tree.insert(
                    "",
                    tk.END,
                    values=(idx, item_type, entry.get("shortcode") or "", cap, entry.get("url") or ""),
                )
                tree.selection_add(iid)

        type_box.bind("<<ComboboxSelected>>", populate)
        populate()

        self._btn(top_bar, "Select All", lambda: tree.selection_set(tree.get_children()), bg="#334155").pack(
            side=tk.LEFT, padx=(0, 6)
        )
        self._btn(top_bar, "Clear Selection", lambda: tree.selection_set(()), bg="#334155").pack(side=tk.LEFT)

        def collect_selected_urls() -> list[str]:
            sel = tree.selection() or tree.get_children()
            urls: list[str] = []
            for iid in sel:
                vals = tree.item(iid, "values")
                if vals and len(vals) >= 5 and vals[4]:
                    urls.append(str(vals[4]))
            return urls

        def enqueue_selected(and_start: bool) -> None:
            urls = collect_selected_urls()
            if not urls:
                messagebox.showinfo("No Selection", "Select at least one post to add.", parent=dlg)
                return
            if self.runner is not None:
                messagebox.showinfo("Queue Active", "Stop the running queue before adding discovered links.", parent=dlg)
                return
            existing_text = self.input_text.get("1.0", tk.END).strip()
            self.input_text.insert(tk.END, ("\n" if existing_text else "") + "\n".join(urls))
            updated, added = merge_links(self.links, urls, platform_filter=self.platform_filter_var.get())
            self.links = updated
            self._render_table()
            self._update_stats()
            save_session_ledger(self.links, self.state_dir)
            self._log(f"Profile @{username}: added {added} new post(s) to queue ({len(urls) - added} duplicate(s) skipped).")
            dlg.destroy()
            if and_start:
                self._start_queue()

        foot = ttk.Frame(dlg)
        foot.pack(fill=tk.X, padx=14, pady=(0, 12))
        self._btn(foot, "Add Selected to Queue", lambda: enqueue_selected(False), bg="#0284c7").pack(
            side=tk.LEFT, padx=(0, 8)
        )
        self._btn(foot, "Add & Start Download", lambda: enqueue_selected(True), bg="#16a34a").pack(
            side=tk.LEFT, padx=(0, 8)
        )
        self._btn(foot, "Close", dlg.destroy, bg="#475569").pack(side=tk.RIGHT)

    def _schedule_filter_refresh(self) -> None:
        if self._search_after_id is not None:
            self.root.after_cancel(self._search_after_id)
        self._search_after_id = self.root.after(120, self._on_filter_change)

    def _on_filter_change(self, _evt: object = None) -> None:
        self._search_after_id = None
        self._render_table()

    def _selected_link(self) -> Optional[ParsedLink]:
        sel = self.tree.selection()
        if not sel:
            return None
        vals = self.tree.item(sel[0], "values")
        if not vals:
            return None
        try:
            idx = int(vals[0])
        except (ValueError, TypeError):
            return None
        for item in self.links:
            if item.index == idx:
                return item
        return None

    def _on_row_double_click(self, event: tk.Event) -> None:  # type: ignore[type-arg]
        iid = self.tree.identify_row(event.y)
        if iid:
            self.tree.selection_set(iid)
        self._ctx_open_saved_file(fallback_to_url=True)

    def _on_row_right_click(self, event: tk.Event) -> None:  # type: ignore[type-arg]
        iid = self.tree.identify_row(event.y)
        if iid:
            self.tree.selection_set(iid)
            self.row_menu.tk_popup(event.x_root, event.y_root)

    def _ctx_open_saved_file(self, fallback_to_url: bool = False) -> None:
        item = self._selected_link()
        if not item:
            return
        for raw_path in item.saved_files:
            p = Path(raw_path)
            if p.exists():
                if sys.platform == "win32":
                    os.startfile(str(p))  # type: ignore[attr-defined]
                return
        if fallback_to_url:
            webbrowser.open(item.canonical_url)
            return
        target_dir = Path(self.output_dir_var.get())
        if self.subfolder_var.get():
            target_dir = target_dir / item.platform
        target_dir.mkdir(parents=True, exist_ok=True)
        if sys.platform == "win32":
            os.startfile(str(target_dir))  # type: ignore[attr-defined]

    def _ctx_open_url(self) -> None:
        item = self._selected_link()
        if item:
            webbrowser.open(item.canonical_url)

    def _ctx_copy_url(self) -> None:
        item = self._selected_link()
        if item:
            self.root.clipboard_clear()
            self.root.clipboard_append(item.canonical_url)
            self._log(f"Copied URL: {item.canonical_url}")

    def _ctx_retry_row(self) -> None:
        item = self._selected_link()
        if not item:
            return
        if self.runner is not None:
            messagebox.showinfo("Queue Active", "Stop or wait for the active queue before retrying a single row.")
            return
        item.status = "pending"
        item.note = "Queued for retry"
        item.error_code = ""
        self._refresh_row(item)
        save_session_ledger(self.links, self.state_dir)
        self._start_queue(bypass_history_keys={item.dedupe_key})

    def _ctx_remove_row(self) -> None:
        item = self._selected_link()
        if not item:
            return
        if self.runner is not None:
            messagebox.showinfo("Queue Active", "Stop the queue before removing rows.")
            return
        self.links = [x for x in self.links if x.index != item.index]
        self._render_table()
        self._update_stats()
        save_session_ledger(self.links, self.state_dir)

    def _clear_download_history(self) -> None:
        if messagebox.askyesno(
            "Clear Download History",
            "Forget the saved history of previously downloaded links? (Saved files on disk will NOT be deleted.)",
        ):
            self.history_store.clear()
            self._log("Cleared download history registry.")

    def _row_values(self, item: ParsedLink) -> tuple:
        return (
            item.index,
            item.platform,
            item.status,
            item.files_saved,
            item.note,
            item.canonical_url,
        )

    def _filtered_links(self) -> list[ParsedLink]:
        return filter_links(
            self.links,
            status_filter=self.view_status_var.get(),
            platform_filter=self.view_platform_var.get(),
            search_query=self.search_query_var.get(),
        )

    def _on_filter_change(self, _evt: object = None) -> None:
        self._render_table()

    def _reset_filters(self) -> None:
        self.view_status_var.set("all")
        self.view_platform_var.set("all")
        self.search_query_var.set("")
        self._render_table()

    def _export_filtered_txt(self) -> None:
        visible = self._filtered_links()
        if not visible:
            messagebox.showinfo("Nothing to Export", "No links match the current filter.")
            return
        dest = filedialog.asksaveasfilename(
            title="Export filtered links",
            defaultextension=".txt",
            initialfile="snapora_filtered_links.txt",
            filetypes=[("Text files", "*.txt")],
        )
        if not dest:
            return
        Path(dest).write_text("\n".join(x.canonical_url for x in visible) + "\n", encoding="utf-8")
        self._log(f"Exported {len(visible)} filtered URL(s) to {dest}")

    def _render_table(self) -> None:
        self.tree.delete(*self.tree.get_children())
        self.tree_rows.clear()
        visible = self._filtered_links()
        for item in visible:
            iid = self.tree.insert(
                "",
                tk.END,
                values=self._row_values(item),
                tags=(item.status,),
            )
            self.tree_rows[item.index] = iid
        self.filter_count_var.set(f"Showing {len(visible)} / {len(self.links)}")

    def _refresh_row(self, item: ParsedLink) -> None:
        matches_filter = bool(
            filter_links(
                [item],
                status_filter=self.view_status_var.get(),
                platform_filter=self.view_platform_var.get(),
                search_query=self.search_query_var.get(),
            )
        )
        iid = self.tree_rows.get(item.index)
        if matches_filter and iid:
            self.tree.item(iid, values=self._row_values(item), tags=(item.status,))
            self.tree.see(iid)
        elif matches_filter != bool(iid):
            self._render_table()
        self._update_stats()

    def _update_stats(self, live_stats: Optional[QueueStats] = None) -> None:
        if live_stats is not None:
            self._last_stats = live_stats
        total = len(self.links)
        completed = sum(1 for x in self.links if x.status == "completed")
        login_wall = sum(1 for x in self.links if x.status == "login_wall")
        preview_only = sum(1 for x in self.links if x.status == "preview_only")
        moved_cnt = sum(1 for x in self.links if x.status == "already_downloaded")
        failed = sum(1 for x in self.links if x.status in ("failed", "rate_limited"))
        done = completed + login_wall + preview_only + moved_cnt + failed
        files_saved = sum(x.files_saved for x in self.links)
        pct = (done / total * 100.0) if total else 0.0
        self.progress_bar["value"] = pct
        self.progress_stats_var.set(
            f"Queued: {total} | Completed: {completed} | Files Saved: {files_saved} | "
            f"Login/Gated: {login_wall} | Preview Only: {preview_only} | Moved/Missing: {moved_cnt} | Failed: {failed}"
        )
        stats = self._last_stats
        if stats:
            net_label = "Offline (Auto-Paused)" if stats.offline_paused else "Online"
            speed_str = f"{format_bytes(stats.speed_bps)}/s" if stats.speed_bps > 0 else "--/s"
            eta_str = format_duration(stats.eta_seconds)
            self.throughput_stats_var.set(
                f"Downloaded: {format_bytes(stats.bytes_downloaded)} | Speed: {speed_str} | ETA: {eta_str} | "
                f"Same-Path Ignored: {stats.ignored_same_path} | Moved/Missing: {stats.moved_missing} | Net: {net_label}"
            )

    def _start_queue(self, bypass_history_keys: Optional[set[str]] = None) -> None:
        if self.runner is not None:
            return
        if not self.links:
            self._extract_links()
        if not self.links:
            messagebox.showwarning("No Links", "No supported Snapora links were found in the input box.")
            return

        try:
            api_base = self._active_api_base()
        except RuntimeError:
            messagebox.showwarning("Backend Not Ready", "Wait for the local Snapora engine to finish starting.")
            return

        if not self.backend.check_health(api_base):
            messagebox.showerror("Backend Unreachable", f"Snapora backend is not responding at {api_base}.")
            return

        self._persist_settings()
        self.start_btn.configure(state="disabled")
        self.pause_btn.configure(state="normal", text="Pause")
        self.stop_btn.configure(state="normal")

        self.runner = QueueRunner(
            api_base=api_base,
            links=self.links,
            output_dir=Path(self.output_dir_var.get()),
            quality_preference=self.quality_var.get(),
            delay_seconds=float(self.delay_var.get()),
            subfolder_per_platform=self.subfolder_var.get(),
            skip_existing=self.skip_existing_var.get(),
            check_internet=self.check_internet_var.get(),
            history_store=self.history_store if self.track_history_var.get() else None,
            bypass_history_keys=bypass_history_keys,
            on_item_update=lambda item: self.ui_queue.put(("item", item)),
            on_log=lambda msg: self.ui_queue.put(("log", msg)),
            on_stats=lambda st: self.ui_queue.put(("stats", st)),
            on_batch_complete=lambda summary: self.ui_queue.put(("batch_complete", summary)),
            on_done=lambda stopped: self.ui_queue.put(("done", stopped)),
        )
        self._log(
            f"Starting queue ({len(self.links)} items) -> {self.output_dir_var.get()} "
            f"[quality={self.quality_var.get()}, delay={self.delay_var.get()}s]"
        )
        self.runner.start()

    def _show_history_review_dialog(self, summary: BatchCompletionSummary) -> None:
        if not summary.moved_or_missing and not summary.same_path_ignored:
            return
        dlg = tk.Toplevel(self.root)
        dlg.title("Already-Downloaded Links Check")
        dlg.geometry("760x440")
        dlg.configure(bg="#0f172a")
        dlg.transient(self.root)
        dlg.grab_set()

        ttk.Label(
            dlg,
            text="Duplicate History Summary (Saved Path Check)",
            font=("Segoe UI", 12, "bold"),
            foreground="#f8fafc",
        ).pack(anchor=tk.W, padx=14, pady=(12, 4))
        ttk.Label(
            dlg,
            text=(
                f"• Already saved in current path (ignored): {len(summary.same_path_ignored)} link(s)\n"
                f"• Previously downloaded, but files are NOT in current path (moved or different folder): {len(summary.moved_or_missing)} link(s)"
            ),
            foreground="#cbd5e1",
        ).pack(anchor=tk.W, padx=14, pady=(0, 8))

        box = tk.Text(
            dlg,
            height=14,
            bg="#0b1220",
            fg="#e2e8f0",
            relief=tk.FLAT,
            font=("Consolas", 9),
        )
        box.pack(fill=tk.BOTH, expand=True, padx=14, pady=(0, 10))
        if summary.moved_or_missing:
            box.insert(tk.END, "=== Files NOT found in current save path (available to re-download) ===\n")
            for link in summary.moved_or_missing:
                box.insert(tk.END, f"{link.canonical_url}\n")
        if summary.same_path_ignored:
            box.insert(tk.END, "\n=== Already saved in same path (ignored cleanly) ===\n")
            for link in summary.same_path_ignored:
                box.insert(tk.END, f"{link.canonical_url}\n")
        box.configure(state="disabled")

        btn_bar = ttk.Frame(dlg)
        btn_bar.pack(fill=tk.X, padx=14, pady=(0, 12))

        if summary.moved_or_missing:
            def redownload_missing() -> None:
                bypass_keys = set()
                for link in summary.moved_or_missing:
                    link.status = "pending"
                    link.note = "Queued for re-download"
                    link.error_code = ""
                    bypass_keys.add(link.dedupe_key)
                self._render_table()
                self._update_stats()
                dlg.destroy()
                self._start_queue(bypass_history_keys=bypass_keys)

            def export_moved() -> None:
                dest = filedialog.asksaveasfilename(
                    parent=dlg,
                    title="Export moved/missing links",
                    defaultextension=".txt",
                    initialfile="snapora_moved_links.txt",
                    filetypes=[("Text files", "*.txt")],
                )
                if dest:
                    Path(dest).write_text(
                        "\n".join(x.canonical_url for x in summary.moved_or_missing) + "\n",
                        encoding="utf-8",
                    )

            self._btn(
                btn_bar,
                f"Re-download Moved / Missing ({len(summary.moved_or_missing)})",
                redownload_missing,
                bg="#16a34a",
            ).pack(side=tk.LEFT, padx=(0, 8))
            self._btn(btn_bar, "Export Moved (.txt)", export_moved, bg="#334155").pack(side=tk.LEFT, padx=(0, 8))

        self._btn(btn_bar, "Close", dlg.destroy, bg="#475569").pack(side=tk.RIGHT)

    def _toggle_pause(self) -> None:
        if not self.runner:
            return
        if self.runner.is_paused():
            self.runner.resume()
            self.pause_btn.configure(text="Pause")
            self._log("Queue resumed.")
        else:
            self.runner.pause()
            self.pause_btn.configure(text="Resume")
            self._log("Queue paused after current step.")

    def _stop_queue(self) -> None:
        if not self.runner:
            return
        self.runner.stop()
        self._log("Stopping queue gracefully...")

    def _retry_incomplete(self) -> None:
        if self.runner is not None:
            messagebox.showinfo("Queue Active", "Stop the running queue first before resetting items.")
            return
        count = 0
        for item in self.links:
            if item.status != "completed":
                item.status = "pending"
                item.note = "Queued for retry"
                item.error_code = ""
                self._refresh_row(item)
                count += 1
        self._log(f"Reset {count} non-completed link(s) to pending.")

    def _export_skipped_txt(self) -> None:
        remaining = [x.canonical_url for x in self.links if x.status != "completed"]
        if not remaining:
            messagebox.showinfo("Nothing to Export", "All queued links are completed (or queue is empty).")
            return
        dest = filedialog.asksaveasfilename(
            title="Export skipped / remaining links",
            defaultextension=".txt",
            initialfile="snapora_remaining_links.txt",
            filetypes=[("Text files", "*.txt")],
        )
        if not dest:
            return
        Path(dest).write_text("\n".join(remaining) + "\n", encoding="utf-8")
        self._log(f"Exported {len(remaining)} skipped/remaining URL(s) to {dest}")

    def _log(self, msg: str) -> None:
        self.log_text.configure(state="normal")
        self.log_text.insert(tk.END, msg + "\n")
        self.log_text.see(tk.END)
        self.log_text.configure(state="disabled")

    def _poll_ui_queue(self) -> None:
        try:
            while True:
                event = self.ui_queue.get_nowait()
                kind = event[0]
                if kind == "backend_status":
                    _, ok, msg = event
                    self.backend_status_var.set(msg)
                    self.status_badge.configure(fg="#4ade80" if ok else "#f87171")
                elif kind == "item":
                    self._refresh_row(event[1])
                    self._ledger_dirty = True
                elif kind == "stats":
                    self._update_stats(event[1])
                elif kind == "log":
                    self._log(event[1])
                elif kind == "profile_result":
                    _, ok, payload = event
                    self.discover_btn.configure(state="normal", text="Discover Profile")
                    if ok:
                        self._log(
                            f"Profile discovery loaded {len(payload.get('items') or [])} item(s) for @{(payload.get('profile') or {}).get('username', '')}."
                        )
                        self._show_profile_discovery_dialog(payload)
                    else:
                        self._log(f"Profile discovery failed: {payload}")
                        messagebox.showwarning("Profile Discovery", str(payload))
                elif kind == "batch_complete":
                    summary = event[1]
                    if self.auto_save_reports_var.get() and self.links:
                        saved_reports = auto_save_batch_reports(self.links, Path(self.output_dir_var.get()))
                        if "csv" in saved_reports:
                            self._log(f"Auto-saved CSV summary report -> {saved_reports['csv']}")
                        if "skipped_txt" in saved_reports:
                            self._log(f"Auto-saved skipped links (.txt) -> {saved_reports['skipped_txt']}")
                    if not summary.stopped_early and (summary.moved_or_missing or summary.same_path_ignored):
                        self.root.after(150, lambda s=summary: self._show_history_review_dialog(s))
                elif kind == "done":
                    stopped = event[1]
                    self.runner = None
                    self.start_btn.configure(state="normal")
                    self.pause_btn.configure(state="disabled", text="Pause")
                    self.stop_btn.configure(state="disabled")
                    if self.links:
                        save_session_ledger(self.links, self.state_dir)
                        self._ledger_dirty = False
                    self._log("Queue stopped by user." if stopped else "Queue finished!")
        except queue.Empty:
            pass
        if self._ledger_dirty and self.links:
            save_session_ledger(self.links, self.state_dir)
            self._ledger_dirty = False
        self.root.after(100, self._poll_ui_queue)

    def _on_close(self) -> None:
        if self._search_after_id is not None:
            self.root.after_cancel(self._search_after_id)
        if self.runner:
            self.runner.stop()
        self._persist_settings()
        if self.links:
            save_session_ledger(self.links, self.state_dir)
        self.backend.stop()
        self.root.destroy()


def main() -> None:
    root = tk.Tk()
    SnaporaDesktopApp(root)
    root.mainloop()


if __name__ == "__main__":
    main()
