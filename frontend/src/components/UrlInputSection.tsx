import React, { useState, useEffect, useRef } from 'react';
import { useQueue } from '../context/QueueContext.js';
import { useProfileGallery } from '../context/ProfileGalleryContext.js';
import { getRecentDownloads, clearRecentDownloads, RecentDownloadItem } from '../utils/recentHistory.js';
import { parseInstagramUrl } from '../utils/urlValidator.js';
import { universalPlatformRegistry } from '../utils/platformDetector.js';

export interface UrlInputSectionProps {
  workspaceMode?: 'instagram' | 'redgifs';
  onSwitchToYouTube?: (url?: string, autoResolve?: boolean) => void;
  onSwitchToPinterest?: (url?: string, autoResolve?: boolean) => void;
  onSwitchToTikTok?: (url?: string, autoResolve?: boolean) => void;
  onSwitchToRedGifs?: () => void;
}

const AUTO_ROUTE_STORAGE_KEY = 'snapora_auto_route';

export const UrlInputSection: React.FC<UrlInputSectionProps> = ({
  workspaceMode = 'instagram',
  onSwitchToYouTube,
  onSwitchToPinterest,
  onSwitchToTikTok,
  onSwitchToRedGifs
}) => {
  const { addUrls, userAccessToken, setUserAccessToken, state } = useQueue();
  const { loadProfile, state: profileGalleryState } = useProfileGallery();
  const isSubmittingRef = useRef<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [inputText, setInputText] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showRecent, setShowRecent] = useState(false);
  const [recentList, setRecentList] = useState<RecentDownloadItem[]>([]);
  const [feedback, setFeedback] = useState<{ message: string; type: 'success' | 'warn' | 'error' } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [autoRouteEnabled, setAutoRouteEnabled] = useState<boolean>(() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem(AUTO_ROUTE_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const toggleAutoRoute = () => {
    setAutoRouteEnabled((prev) => {
      const next = !prev;
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(AUTO_ROUTE_STORAGE_KEY, String(next));
        }
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  };

  // Extract candidate profile username from input if present
  const candidateProfileUsername = React.useMemo(() => {
    if (!inputText.trim()) return null;
    const lines = inputText
      .split(/(?:\r?\n|,|\s)+/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    for (const line of lines) {
      const parsed = parseInstagramUrl(line);
      if (parsed.valid && (!parsed.platform || parsed.platform === 'instagram') && parsed.mediaType === 'profile' && parsed.username) {
        return parsed.username.toLowerCase();
      }
    }
    return null;
  }, [inputText]);

  // Detect if user pasted YouTube, Pinterest, TikTok, or RedGIFs links into the queue input
  const { detectedYouTubeUrl, detectedPinterestUrl, detectedTikTokUrl, detectedRedGifsCount } = React.useMemo(() => {
    if (!inputText.trim()) {
      return {
        detectedYouTubeUrl: null as string | null,
        detectedPinterestUrl: null as string | null,
        detectedTikTokUrl: null as string | null,
        detectedRedGifsCount: 0
      };
    }
    const lines = inputText.split(/(?:\r?\n|,|\s)+/).map((l) => l.trim()).filter(Boolean);
    const ytLines: string[] = [];
    const pinLines: string[] = [];
    const ttLines: string[] = [];
    let redGifsCount = 0;

    for (const l of lines) {
      const res = universalPlatformRegistry.detectPlatform(l);
      if (res.platformId === 'youtube' || l.includes('youtube.com') || l.includes('youtu.be')) {
        ytLines.push(l);
      } else if (res.platformId === 'pinterest' || l.includes('pinterest.') || l.includes('pin.it/')) {
        pinLines.push(l);
      } else if (res.platformId === 'tiktok' || l.includes('tiktok.com')) {
        ttLines.push(l);
      } else if (res.platformId === 'redgifs' || l.includes('redgifs.com') || l.includes('gifdeliverynetwork.com')) {
        redGifsCount++;
      }
    }

    return {
      detectedYouTubeUrl: ytLines.length > 0 ? ytLines.join('\n') : null,
      detectedPinterestUrl: pinLines.length > 0 ? pinLines.join('\n') : null,
      detectedTikTokUrl: ttLines.length > 0 ? ttLines.join('\n') : null,
      detectedRedGifsCount: redGifsCount
    };
  }, [inputText]);

  const hasYouTubeLink = Boolean(detectedYouTubeUrl);
  const hasPinterestLink = Boolean(detectedPinterestUrl);
  const hasTikTokLink = Boolean(detectedTikTokUrl);
  const hasRedGifsLink = detectedRedGifsCount > 0;

  const handlePasteFromClipboard = async () => {
    try {
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          setInputText((prev) => (prev.trim() ? `${prev.trim()}\n${text.trim()}` : text.trim()));
          textareaRef.current?.focus();
          return;
        }
      }
    } catch {
      // Clipboard API may be blocked without permission
    }
    textareaRef.current?.focus();
  };

  // Check if profile discovery is currently active for the same profile
  const isSameProfileLoading = Boolean(
    profileGalleryState.isLoading &&
      (!candidateProfileUsername ||
        candidateProfileUsername === profileGalleryState.targetUsername ||
        candidateProfileUsername === profileGalleryState.profile?.username)
  );

  const isButtonDisabled = !inputText.trim() || isSubmitting || isSameProfileLoading;

  // Auto-expand textarea naturally as lines are added
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      const scrollHeight = textareaRef.current.scrollHeight;
      textareaRef.current.style.height = `${Math.max(64, scrollHeight)}px`;
    }
  }, [inputText]);

  // Sync recent items from local storage whenever jobs change or on mount
  useEffect(() => {
    setRecentList(getRecentDownloads());
  }, [state.jobs]);

  const handleAddAnotherLink = () => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const start = textarea.selectionStart ?? inputText.length;
    const end = textarea.selectionEnd ?? inputText.length;

    // Insert a new blank line at cursor / selection position
    const before = inputText.substring(0, start);
    const after = inputText.substring(end);
    const newText = `${before}\n${after}`;
    const newCursorPos = start + 1;

    setInputText(newText);

    // Keep focus and position cursor onto the new line
    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(newCursorPos, newCursorPos);
        textareaRef.current.scrollTop = textareaRef.current.scrollHeight;
      }
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim() || isSubmittingRef.current || isSameProfileLoading) {
      return;
    }

    // Set lock synchronously before initiating asynchronous operations
    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const lines = inputText
        .split(/(?:\r?\n|,|\s)+/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);

      // Separate profile URLs from media post/reel URLs
      const profileLines: string[] = [];
      const mediaLines: string[] = [];

      for (const line of lines) {
        const parsed = parseInstagramUrl(line);
        const detectedPlatformId = parsed.platform || universalPlatformRegistry.detectPlatform(line).platformId;
        if (
          autoRouteEnabled &&
          (detectedPlatformId === 'youtube' || detectedPlatformId === 'pinterest' || detectedPlatformId === 'tiktok')
        ) {
          continue;
        }
        if (parsed.valid && (!parsed.platform || parsed.platform === 'instagram') && parsed.mediaType === 'profile') {
          profileLines.push(line);
        } else {
          mediaLines.push(line);
        }
      }

      if (autoRouteEnabled && profileLines.length === 0 && mediaLines.length === 0) {
        if (detectedYouTubeUrl && onSwitchToYouTube) {
          setInputText('');
          onSwitchToYouTube(detectedYouTubeUrl, true);
          return;
        }
        if (detectedPinterestUrl && onSwitchToPinterest) {
          setInputText('');
          onSwitchToPinterest(detectedPinterestUrl, true);
          return;
        }
        if (detectedTikTokUrl && onSwitchToTikTok) {
          setInputText('');
          onSwitchToTikTok(detectedTikTokUrl, true);
          return;
        }
      }

      if (profileLines.length > 0 && mediaLines.length === 0) {
        const firstParsed = parseInstagramUrl(profileLines[0]);
        loadProfile(profileLines[0]);
        setFeedback({
          message: `Discovered Instagram profile @${firstParsed.username || 'creator'}. Opening media gallery...`,
          type: 'success'
        });
        setInputText('');
        setTimeout(() => {
          setFeedback(null);
        }, 4500);
        return;
      }

      if (profileLines.length > 0) {
        loadProfile(profileLines[0]);
      }

      // Only non-profile lines enter the download queue
      const result = addUrls(mediaLines.join('\n'));

      if (result.addedCount > 0) {
        const parts = [`Added ${result.addedCount} URL${result.addedCount > 1 ? 's' : ''} to queue`];
        if (profileLines.length > 0) {
          parts.push(`(and opened profile gallery)`);
        }
        if (result.duplicateCount > 0) {
          parts.push(`(${result.duplicateCount} duplicate${result.duplicateCount > 1 ? 's' : ''} skipped)`);
        }
        if (result.invalidCount > 0) {
          parts.push(`(${result.invalidCount} invalid skipped)`);
        }
        setFeedback({ message: parts.join(' '), type: 'success' });
        setInputText('');
      } else if (result.duplicateCount > 0) {
        setFeedback({
          message: `All ${result.duplicateCount} URL${result.duplicateCount > 1 ? 's' : ''} are already in queue`,
          type: 'warn'
        });
        setInputText('');
      } else if (profileLines.length > 0) {
        setFeedback({
          message: 'Opened Instagram profile media gallery.',
          type: 'success'
        });
        setInputText('');
      } else if (result.invalidCount > 0) {
        setFeedback({
          message:
            workspaceMode === 'redgifs'
              ? 'No valid RedGIFs URLs recognized. Expected format: https://www.redgifs.com/watch/<id> or /ifr/<id>'
              : 'No valid Instagram or RedGIFs URLs recognized. Expected format: instagram.com/p/..., /reel/..., or redgifs.com/watch/...',
          type: 'error'
        });
      }

      setTimeout(() => {
        setFeedback(null);
      }, 4500);
    } finally {
      // Release lock synchronously in finally block after submission processing finishes
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handlePasteRecent = (url: string) => {
    setInputText((prev) => (prev ? `${prev.trim()}\n${url}` : url));
  };

  const handleClearHistory = () => {
    clearRecentDownloads();
    setRecentList([]);
    setShowRecent(false);
  };

  const detectedCount = inputText.trim()
    ? inputText.trim().split(/(?:\r?\n|,|\s)+/).filter(Boolean).length
    : 0;

  return (
    <section aria-label="URL Input" className="glass-panel" style={{ padding: '2rem 1.75rem', marginBottom: '2rem' }}>
      <form onSubmit={handleSubmit}>
        {/* Clean, consumer-friendly header */}
        <div style={{ marginBottom: '1.25rem', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <h2
              style={{
                fontSize: '1.45rem',
                fontWeight: 800,
                color: 'var(--text-main)',
                letterSpacing: '-0.02em',
                marginBottom: '0.35rem'
              }}
            >
              {workspaceMode === 'redgifs' ? 'RedGIFs Multi-Link Downloader' : 'Instagram Media Downloader'}
            </h2>
            <p style={{ fontSize: '0.92rem', color: 'var(--text-secondary)', margin: 0 }}>
              {workspaceMode === 'redgifs'
                ? 'Paste RedGIFs link(s) below — downloads highest resolution (HD) by default with SD/Silent/GIF options.'
                : 'Paste your Instagram or RedGIFs link(s) below to get photos and videos.'}
            </p>
          </div>

          {recentList.length > 0 && (
            <button
              type="button"
              onClick={() => setShowRecent(!showRecent)}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--accent-cyan)',
                fontSize: '0.8rem',
                cursor: 'pointer',
                fontWeight: 600,
                padding: '0.25rem 0.5rem',
                borderRadius: '6px'
              }}
              aria-expanded={showRecent}
            >
              🕒 {showRecent ? 'Hide Recent Links' : `Recent Links (${recentList.length})`}
            </button>
          )}
        </div>

        {/* Expandable Recent Links Tray */}
        {showRecent && recentList.length > 0 && (
          <div
            style={{
              marginBottom: '1.25rem',
              padding: '0.9rem 1rem',
              background: 'rgba(255, 255, 255, 0.02)',
              borderRadius: 'var(--radius-sm)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.65rem'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                Recent Links (Stored locally in your browser)
              </span>
              <button
                type="button"
                onClick={handleClearHistory}
                className="btn btn-outline-danger btn-sm"
                style={{ fontSize: '0.72rem', padding: '0.2rem 0.5rem' }}
              >
                Clear History
              </button>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', maxHeight: '130px', overflowY: 'auto' }}>
              {recentList.map((item) => (
                <button
                  key={item.id || item.shortcode}
                  type="button"
                  onClick={() => handlePasteRecent(item.url)}
                  style={{
                    background: 'rgba(255, 255, 255, 0.04)',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: '6px',
                    padding: '0.35rem 0.65rem',
                    color: 'var(--text-main)',
                    fontSize: '0.76rem',
                    fontFamily: 'monospace',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    transition: 'var(--transition)'
                  }}
                  title={`Click to paste ${item.url}`}
                >
                  <span>+</span>
                  <span>{item.shortcode}</span>
                  {item.author && <span style={{ color: 'var(--text-muted)' }}>@{item.author}</span>}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Single Visual Container for the URL input and the subtle Add Another Link action */}
        <div
          className="url-input-container"
          style={{
            position: 'relative',
            background: 'var(--bg-input)',
            border: `1px solid ${isFocused ? 'var(--border-focus)' : 'var(--border-subtle)'}`,
            borderRadius: 'var(--radius-sm)',
            padding: '0.85rem 1rem 0.65rem 1rem',
            marginBottom: '1.25rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.45rem',
            transition: 'var(--transition)'
          }}
        >
          <textarea
            ref={textareaRef}
            id="url-input"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                handleSubmit(e);
              }
            }}
            placeholder={
              workspaceMode === 'redgifs'
                ? 'Paste your RedGIFs link(s) here (one per line for multi-link download)...'
                : 'Paste your Instagram link here...'
            }
            rows={2}
            aria-label={workspaceMode === 'redgifs' ? 'RedGIFs link to download' : 'Instagram link to download'}
            style={{
              width: '100%',
              background: 'transparent',
              border: 'none',
              padding: 0,
              color: 'var(--text-main)',
              fontSize: '0.92rem',
              fontFamily: 'inherit',
              resize: 'none',
              outline: 'none',
              lineHeight: 1.55,
              minHeight: '52px',
              maxHeight: '360px',
              overflowY: 'auto'
            }}
          />

          {/* Subtle "+ Add another link" and quick Paste action inside the same container */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.5rem',
              borderTop: '1px solid var(--border-subtle)',
              paddingTop: '0.45rem'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              <button
                type="button"
                id="add-another-link-btn"
                onClick={handleAddAnotherLink}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: '0.15rem 0.35rem',
                  color: 'var(--text-muted)',
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  fontWeight: 500,
                  borderRadius: '4px',
                  transition: 'var(--transition)'
                }}
                onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--accent-cyan)')}
                onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-muted)')}
                title="Insert a new line for another link"
              >
                <span style={{ fontSize: '0.95rem', fontWeight: 600, lineHeight: 1 }}>+</span>
                <span>Add another link</span>
              </button>

              <button
                type="button"
                onClick={handlePasteFromClipboard}
                data-testid="ig-paste-btn"
                style={{
                  background: 'var(--surface-subtle)',
                  border: '1px solid var(--border-subtle)',
                  padding: '0.2rem 0.55rem',
                  color: 'var(--text-secondary)',
                  fontSize: '0.76rem',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem',
                  fontWeight: 600,
                  borderRadius: '5px',
                  transition: 'var(--transition)'
                }}
                title="Paste link(s) from clipboard"
              >
                <span>📋</span>
                <span>Paste</span>
              </button>

              <button
                type="button"
                onClick={toggleAutoRoute}
                data-testid="auto-route-toggle"
                aria-pressed={autoRouteEnabled}
                style={{
                  background: autoRouteEnabled ? 'rgba(6, 182, 212, 0.14)' : 'var(--surface-subtle)',
                  border: `1px solid ${autoRouteEnabled ? 'rgba(6, 182, 212, 0.45)' : 'var(--border-subtle)'}`,
                  padding: '0.2rem 0.55rem',
                  color: autoRouteEnabled ? 'var(--accent-cyan)' : 'var(--text-muted)',
                  fontSize: '0.74rem',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.3rem',
                  fontWeight: 600,
                  borderRadius: '5px',
                  transition: 'var(--transition)'
                }}
                title="Automatically switch and resolve YouTube, Pinterest, or TikTok links on submit"
              >
                <span>⚡</span>
                <span>Auto-Route: {autoRouteEnabled ? 'ON' : 'OFF'}</span>
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', fontSize: '0.72rem', color: 'var(--text-muted)' }}>
              <span>
                {workspaceMode === 'redgifs'
                  ? 'Supports: Watch · v3 · Iframe · HD Best Default'
                  : 'Supports: Post · Reel · Album · Profile · RedGIFs'}
              </span>
              {detectedCount > 0 && (
                <span
                  style={{
                    padding: '0.1rem 0.45rem',
                    borderRadius: '10px',
                    background: 'rgba(6, 182, 212, 0.12)',
                    color: 'var(--accent-cyan)',
                    fontWeight: 600
                  }}
                >
                  {detectedCount} {detectedCount === 1 ? 'link' : 'links'}
                </span>
              )}
            </div>
          </div>
        </div>

        {hasRedGifsLink && workspaceMode === 'instagram' && (
          <div
            data-testid="redgifs-inline-notice"
            style={{
              padding: '0.6rem 0.9rem',
              borderRadius: 'var(--radius-sm)',
              background: 'rgba(244, 63, 94, 0.08)',
              border: '1px solid rgba(244, 63, 94, 0.25)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.5rem',
              fontSize: '0.82rem',
              color: 'var(--text-main)',
              marginBottom: '1rem',
              flexWrap: 'wrap'
            }}
          >
            <span>
              🔴 Detected {detectedRedGifsCount} RedGIFs {detectedRedGifsCount === 1 ? 'clip' : 'clips'} — click <strong>Fetch Media</strong> to queue directly at highest resolution (HD), with alternative resolution options on every card.
            </span>
            {onSwitchToRedGifs && (
              <button
                type="button"
                onClick={onSwitchToRedGifs}
                className="btn btn-secondary"
                style={{ fontSize: '0.76rem', padding: '0.25rem 0.65rem', borderColor: '#fb7185', color: '#fb7185' }}
              >
                Open RedGIFs Tab ↗
              </button>
            )}
          </div>
        )}

        {hasYouTubeLink && (
          <div
            style={{
              padding: '0.65rem 0.9rem',
              borderRadius: 'var(--radius-sm)',
              background: 'rgba(239, 68, 68, 0.08)',
              border: '1px solid rgba(239, 68, 68, 0.25)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.5rem',
              fontSize: '0.82rem',
              color: 'var(--text-main)',
              marginBottom: '1rem',
              flexWrap: 'wrap'
            }}
          >
            <span>📺 Detected YouTube URL. Would you like to open it in the YouTube Workspace?</span>
            {onSwitchToYouTube && (
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => onSwitchToYouTube(detectedYouTubeUrl || undefined, true)}
                  className="btn btn-primary"
                  style={{ fontSize: '0.76rem', padding: '0.25rem 0.65rem' }}
                  data-testid="instant-route-youtube"
                >
                  ⚡ Open &amp; Resolve Now
                </button>
                <button
                  type="button"
                  onClick={() => onSwitchToYouTube(detectedYouTubeUrl || undefined)}
                  className="btn btn-secondary"
                  style={{ fontSize: '0.78rem', padding: '0.25rem 0.65rem', borderColor: '#f87171', color: '#f87171' }}
                >
                  Switch to YouTube Workspace ↗
                </button>
              </div>
            )}
          </div>
        )}

        {hasPinterestLink && (
          <div
            style={{
              padding: '0.65rem 0.9rem',
              borderRadius: 'var(--radius-sm)',
              background: 'rgba(225, 29, 72, 0.08)',
              border: '1px solid rgba(225, 29, 72, 0.25)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.5rem',
              fontSize: '0.82rem',
              color: 'var(--text-main)',
              marginBottom: '1rem',
              flexWrap: 'wrap'
            }}
          >
            <span>📌 Detected Pinterest URL. Would you like to open it in the Pinterest Workspace?</span>
            {onSwitchToPinterest && (
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => onSwitchToPinterest(detectedPinterestUrl || undefined, true)}
                  className="btn btn-primary"
                  style={{ fontSize: '0.76rem', padding: '0.25rem 0.65rem' }}
                  data-testid="instant-route-pinterest"
                >
                  ⚡ Open &amp; Resolve Now
                </button>
                <button
                  type="button"
                  onClick={() => onSwitchToPinterest(detectedPinterestUrl || undefined)}
                  className="btn btn-secondary"
                  style={{ fontSize: '0.78rem', padding: '0.25rem 0.65rem', borderColor: '#fb7185', color: '#fb7185' }}
                >
                  Switch to Pinterest Workspace ↗
                </button>
              </div>
            )}
          </div>
        )}

        {hasTikTokLink && (
          <div
            style={{
              padding: '0.65rem 0.9rem',
              borderRadius: 'var(--radius-sm)',
              background: 'rgba(6, 182, 212, 0.08)',
              border: '1px solid rgba(6, 182, 212, 0.25)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.5rem',
              fontSize: '0.82rem',
              color: 'var(--text-main)',
              marginBottom: '1rem',
              flexWrap: 'wrap'
            }}
          >
            <span>🎵 Detected TikTok URL. Would you like to open it in the TikTok Workspace?</span>
            {onSwitchToTikTok && (
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => onSwitchToTikTok(detectedTikTokUrl || undefined, true)}
                  className="btn btn-primary"
                  style={{ fontSize: '0.76rem', padding: '0.25rem 0.65rem' }}
                  data-testid="instant-route-tiktok"
                >
                  ⚡ Open &amp; Resolve Now
                </button>
                <button
                  type="button"
                  onClick={() => onSwitchToTikTok(detectedTikTokUrl || undefined)}
                  className="btn btn-secondary"
                  style={{ fontSize: '0.78rem', padding: '0.25rem 0.65rem', borderColor: 'var(--accent-cyan)', color: 'var(--accent-cyan)' }}
                >
                  Switch to TikTok Workspace ↗
                </button>
              </div>
            )}
          </div>
        )}

        {/* Primary Action Row with clear spacing */}
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '0.75rem' }}>
          {inputText && (
            <button
              type="button"
              onClick={() => setInputText('')}
              className="btn btn-secondary"
              style={{ fontSize: '0.85rem', padding: '0.65rem 1rem' }}
            >
              Clear
            </button>
          )}

          <button
            type="submit"
            id="fetch-media-btn"
            disabled={isButtonDisabled}
            className="btn btn-primary"
            style={{
              fontWeight: 700,
              padding: '0.65rem 1.65rem',
              fontSize: '0.94rem',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.5rem',
              opacity: isButtonDisabled ? 0.6 : 1,
              cursor: isButtonDisabled ? 'not-allowed' : 'pointer'
            }}
          >
            <span>Fetch Media</span>
            {detectedCount > 1 && (
              <span
                style={{
                  fontSize: '0.75rem',
                  background: 'rgba(255, 255, 255, 0.22)',
                  padding: '0.1rem 0.45rem',
                  borderRadius: '10px'
                }}
              >
                {detectedCount} links
              </span>
            )}
          </button>
        </div>

        {/* Subtle Advanced Options Link (Meta Token) */}
        <div style={{ marginTop: '0.85rem', display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            onClick={() => setShowAdvanced(!showAdvanced)}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--text-muted)',
              fontSize: '0.74rem',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.3rem'
            }}
            aria-expanded={showAdvanced}
          >
            <span>⚙️ {showAdvanced ? 'Hide Advanced Options' : 'Advanced: Meta Graph API Token (Optional)'}</span>
          </button>
        </div>

        {showAdvanced && (
          <div
            style={{
              marginTop: '0.75rem',
              padding: '0.9rem',
              background: 'rgba(255, 255, 255, 0.02)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)'
            }}
          >
            <label
              htmlFor="user-access-token"
              style={{
                display: 'block',
                fontSize: '0.8rem',
                fontWeight: 600,
                color: 'var(--text-main)',
                marginBottom: '0.4rem'
              }}
            >
              🔑 Optional Meta Graph API User Token
            </label>
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
              <input
                id="user-access-token"
                type="password"
                value={userAccessToken}
                onChange={(e) => setUserAccessToken(e.target.value)}
                placeholder="EAAB... (optional developer token for connected professional accounts)"
                style={{
                  flex: 1,
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '0.5rem 0.75rem',
                  color: 'var(--text-main)',
                  fontSize: '0.82rem',
                  fontFamily: 'monospace'
                }}
              />
              {userAccessToken && (
                <button
                  type="button"
                  onClick={() => setUserAccessToken('')}
                  className="btn btn-secondary btn-sm"
                  style={{ fontSize: '0.75rem' }}
                >
                  Clear Token
                </button>
              )}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.35rem' }}>
              Used to resolve authorized media from connected professional accounts via Meta Graph API v21.0.
            </div>
          </div>
        )}

        {/* Feedback message banner */}
        {feedback && (
          <div
            role="status"
            aria-live="polite"
            style={{
              marginTop: '1.25rem',
              padding: '0.75rem 1rem',
              borderRadius: 'var(--radius-sm)',
              fontSize: '0.85rem',
              fontWeight: 500,
              background:
                feedback.type === 'success'
                  ? 'rgba(16, 185, 129, 0.12)'
                  : feedback.type === 'warn'
                  ? 'rgba(245, 158, 11, 0.12)'
                  : 'rgba(244, 63, 94, 0.12)',
              color:
                feedback.type === 'success'
                  ? '#34d399'
                  : feedback.type === 'warn'
                  ? '#fbbf24'
                  : '#fb7185',
              border: `1px solid ${
                feedback.type === 'success'
                  ? 'rgba(16, 185, 129, 0.3)'
                  : feedback.type === 'warn'
                  ? 'rgba(245, 158, 11, 0.3)'
                  : 'rgba(244, 63, 94, 0.3)'
              }`
            }}
          >
            {feedback.message}
          </div>
        )}
      </form>
    </section>
  );
};
