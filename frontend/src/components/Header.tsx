import React, { useState, useEffect } from 'react';
import { useQueue } from '../context/QueueContext.js';

export interface HeaderProps {
  onSelectWorkspace?: (tab: 'instagram' | 'redgifs' | 'youtube' | 'pinterest' | 'tiktok') => void;
}

export const Header: React.FC<HeaderProps> = ({ onSelectWorkspace }) => {
  const { state } = useQueue();
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = localStorage.getItem('snapora_theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore storage access issues
    }
    return 'dark';
  });
  const [showSupportedServices, setShowSupportedServices] = useState(false);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme);
    }
    try {
      localStorage.setItem('snapora_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const activeJob = state.jobs.find((j) => j.status === 'fetching');
  const queuedCount = state.jobs.filter((j) => j.status === 'queued').length;
  const showStatusBadge = state.isPaused || Boolean(activeJob) || queuedCount > 0;

  return (
    <header style={{ marginBottom: '1.75rem' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '1rem'
        }}
      >
        <a
          href="/"
          aria-label="Snapora Home"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '1rem',
            textDecoration: 'none',
            color: 'inherit',
            borderRadius: '12px',
            outlineOffset: '4px'
          }}
        >
          <div
            style={{
              width: '46px',
              height: '46px',
              borderRadius: '12px',
              background: 'var(--accent-gradient)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: 'var(--accent-glow)',
              fontSize: '1.4rem',
              flexShrink: 0
            }}
            aria-hidden="true"
          >
            ⚡
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
              <h1
                style={{
                  fontSize: 'clamp(1.45rem, 3vw, 1.75rem)',
                  fontWeight: 800,
                  letterSpacing: '-0.02em',
                  background: 'var(--title-gradient)',
                  WebkitBackgroundClip: 'text',
                  WebkitTextFillColor: 'transparent',
                  margin: 0
                }}
              >
                Snapora
              </h1>
              <span
                style={{
                  fontSize: '0.7rem',
                  fontWeight: 700,
                  padding: '0.12rem 0.45rem',
                  borderRadius: '10px',
                  background: 'rgba(16, 185, 129, 0.12)',
                  color: 'var(--status-ready)',
                  border: '1px solid rgba(16, 185, 129, 0.28)'
                }}
              >
                Ad-Free
              </span>
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem', margin: '0.2rem 0 0 0' }}>
              Your Universal Media Workspace • Privacy-first media discovery &amp; management
            </p>
          </div>
        </a>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          {showStatusBadge && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '0.6rem',
                padding: '0.45rem 0.85rem',
                borderRadius: '20px',
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border-subtle)',
                fontSize: '0.82rem'
              }}
              role="status"
              aria-live="polite"
            >
              <div
                style={{
                  width: '8px',
                  height: '8px',
                  borderRadius: '50%',
                  background: state.isPaused
                    ? 'var(--status-queued)'
                    : activeJob
                    ? 'var(--status-fetching)'
                    : 'var(--status-ready)',
                  boxShadow: state.isPaused
                    ? '0 0 8px var(--status-queued)'
                    : activeJob
                    ? '0 0 10px var(--status-fetching)'
                    : '0 0 8px var(--status-ready)'
                }}
              />
              <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>
                {state.isPaused
                  ? 'Queue Paused'
                  : activeJob
                  ? `Resolving ${activeJob.shortcode}...`
                  : `${queuedCount} in queue`}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowSupportedServices((prev) => !prev)}
            className="btn btn-secondary btn-sm"
            style={{
              borderRadius: '20px',
              fontSize: '0.78rem',
              padding: '0.4rem 0.85rem'
            }}
            aria-expanded={showSupportedServices}
            data-testid="supported-services-btn"
          >
            {showSupportedServices ? '− Supported Services' : '+ Supported Services'}
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            className="btn btn-secondary btn-sm"
            style={{
              borderRadius: '20px',
              fontSize: '0.78rem',
              padding: '0.4rem 0.8rem'
            }}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            data-testid="theme-toggle"
          >
            {theme === 'dark' ? '☀️ Light' : '🌙 Dark'}
          </button>
        </div>
      </div>

      {showSupportedServices && (
        <div
          className="glass-panel"
          data-testid="supported-services-panel"
          style={{
            marginTop: '1rem',
            padding: '1rem 1.25rem',
            borderRadius: 'var(--radius-md)',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: '0.85rem'
          }}
        >
          <button
            type="button"
            onClick={() => {
              onSelectWorkspace?.('instagram');
              setShowSupportedServices(false);
            }}
            style={{
              textAlign: 'left',
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              padding: '0.75rem 0.9rem',
              cursor: onSelectWorkspace ? 'pointer' : 'default',
              color: 'var(--text-main)'
            }}
          >
            <div style={{ fontWeight: 700, fontSize: '0.86rem', marginBottom: '0.2rem' }}>📸 Instagram</div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              Multi-link batch queue, Posts, Reels, Carousels, Profile discovery, ZIP export &amp; auto-retries.
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectWorkspace?.('youtube');
              setShowSupportedServices(false);
            }}
            style={{
              textAlign: 'left',
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              padding: '0.75rem 0.9rem',
              cursor: onSelectWorkspace ? 'pointer' : 'default',
              color: 'var(--text-main)'
            }}
          >
            <div style={{ fontWeight: 700, fontSize: '0.86rem', marginBottom: '0.2rem' }}>▶️ YouTube</div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              Single &amp; multi-link batch metadata lookup, direct multi-res thumbnail downloads, embed player &amp; JSON export.
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectWorkspace?.('pinterest');
              setShowSupportedServices(false);
            }}
            style={{
              textAlign: 'left',
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              padding: '0.75rem 0.9rem',
              cursor: onSelectWorkspace ? 'pointer' : 'default',
              color: 'var(--text-main)'
            }}
          >
            <div style={{ fontWeight: 700, fontSize: '0.86rem', marginBottom: '0.2rem' }}>📌 Pinterest</div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              Public Pins &amp; pin.it shortlinks, verified thumbnails, standalone embeds, notes/tags &amp; batch discovery.
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectWorkspace?.('tiktok');
              setShowSupportedServices(false);
            }}
            style={{
              textAlign: 'left',
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              padding: '0.75rem 0.9rem',
              cursor: onSelectWorkspace ? 'pointer' : 'default',
              color: 'var(--text-main)'
            }}
          >
            <div style={{ fontWeight: 700, fontSize: '0.86rem', marginBottom: '0.2rem' }}>🎵 TikTok</div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              Public videos &amp; vm/vt shortlinks, official sandboxed player embed, cover thumbnail &amp; JSON export.
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              onSelectWorkspace?.('redgifs');
              setShowSupportedServices(false);
            }}
            style={{
              textAlign: 'left',
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              padding: '0.75rem 0.9rem',
              cursor: onSelectWorkspace ? 'pointer' : 'default',
              color: 'var(--text-main)'
            }}
          >
            <div style={{ fontWeight: 700, fontSize: '0.86rem', marginBottom: '0.2rem' }}>🔴 RedGIFs</div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', lineHeight: 1.45 }}>
              Multi-link batch downloads, HD best resolution by default, optional SD/Silent/GIF/Poster formats &amp; ZIP export.
            </div>
          </button>
        </div>
      )}
    </header>
  );
};
