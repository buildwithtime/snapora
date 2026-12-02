import React, { useState } from 'react';
import { PinterestResolvedData } from '../types.js';

interface PinterestEmbedPreviewProps {
  data: PinterestResolvedData;
}

const APPROVED_PINTEREST_THUMB_HOST = 'i.pinimg.com';
const APPROVED_PINTEREST_EMBED_HOST = 'assets.pinterest.com';
const PINTEREST_EMBED_SANDBOX = 'allow-scripts allow-same-origin allow-popups';

function isApprovedThumbUrl(urlStr?: string): boolean {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase() === APPROVED_PINTEREST_THUMB_HOST;
  } catch {
    return false;
  }
}

export const PinterestEmbedPreview: React.FC<PinterestEmbedPreviewProps> = ({ data }) => {
  const [showInteractiveEmbed, setShowInteractiveEmbed] = useState(false);

  const safeEmbedUrl = React.useMemo(() => {
    if (!data.embedUrl) return null;
    try {
      const parsed = new URL(data.embedUrl);
      if (
        parsed.protocol === 'https:' &&
        parsed.hostname.toLowerCase() === APPROVED_PINTEREST_EMBED_HOST &&
        parsed.pathname === '/ext/embed.html'
      ) {
        return data.embedUrl;
      }
      return null;
    } catch {
      return null;
    }
  }, [data.embedUrl]);

  const approvedThumbnails = data.thumbnails.filter((t) => isApprovedThumbUrl(t.url));
  const primaryThumb = approvedThumbnails[0];
  const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

  const buildDownloadHref = (url: string, resolution: string) => {
    const filename = `pinterest_${data.pinId}_${resolution}.jpg`;
    return `${apiBaseUrl}/api/download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(filename)}&expectedType=image`;
  };

  return (
    <div
      className="glass-panel"
      style={{
        padding: '1.5rem',
        marginBottom: '2rem',
        borderRadius: 'var(--radius-md)'
      }}
      data-testid="pinterest-embed-preview"
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1rem',
          flexWrap: 'wrap',
          gap: '0.5rem'
        }}
      >
        <h3 style={{ fontSize: '1.05rem', fontWeight: 700, margin: 0, color: 'var(--text-main)' }}>
          Pin Preview &amp; Verified Thumbnail
        </h3>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: '0.76rem',
              padding: '0.2rem 0.6rem',
              borderRadius: '12px',
              background:
                data.embedStatus === 'allowed'
                  ? 'rgba(16, 185, 129, 0.15)'
                  : 'rgba(245, 158, 11, 0.15)',
              color: data.embedStatus === 'allowed' ? 'var(--status-ready)' : 'var(--status-queued)',
              border:
                data.embedStatus === 'allowed'
                  ? '1px solid rgba(16, 185, 129, 0.3)'
                  : '1px solid rgba(245, 158, 11, 0.3)',
              fontWeight: 600
            }}
          >
            {data.embedStatus === 'allowed'
              ? '✓ Embedding Allowed'
              : '⚠️ Embedding Permission Unconfirmed'}
          </span>

          {safeEmbedUrl && (
            <button
              type="button"
              onClick={() => setShowInteractiveEmbed((prev) => !prev)}
              className="btn btn-secondary btn-sm"
              style={{ fontSize: '0.76rem', padding: '0.25rem 0.65rem' }}
              data-testid="toggle-pinterest-embed"
            >
              {showInteractiveEmbed ? '🖼️ Show Thumbnail' : '▶️ Load Pin Embed'}
            </button>
          )}
        </div>
      </div>

      {showInteractiveEmbed && safeEmbedUrl ? (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '0.75rem'
          }}
        >
          <iframe
            src={safeEmbedUrl}
            title={data.title || `Pinterest Pin ${data.pinId}`}
            sandbox={PINTEREST_EMBED_SANDBOX}
            style={{
              width: '100%',
              maxWidth: '460px',
              height: '520px',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-sm)',
              background: '#ffffff'
            }}
          />
          <p style={{ fontSize: '0.76rem', color: 'var(--text-muted)', margin: 0, textAlign: 'center' }}>
            Rendered via official sandboxed Pinterest embed frame (`assets.pinterest.com`). Embedding permission is unconfirmed until loaded.
          </p>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: '1.25rem',
            alignItems: 'start'
          }}
        >
          {primaryThumb ? (
            <div
              style={{
                borderRadius: 'var(--radius-sm)',
                overflow: 'hidden',
                border: '1px solid var(--border-subtle)',
                background: 'rgba(0, 0, 0, 0.25)'
              }}
            >
              <img
                src={primaryThumb.url}
                alt={data.title || `Pinterest Pin ${data.pinId}`}
                style={{
                  width: '100%',
                  maxHeight: '380px',
                  objectFit: 'contain',
                  display: 'block',
                  background: '#060911'
                }}
              />
              <div
                style={{
                  padding: '0.75rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '0.5rem',
                  fontSize: '0.78rem'
                }}
              >
                <span style={{ color: 'var(--text-secondary)', fontFamily: 'monospace' }}>
                  {primaryThumb.width && primaryThumb.height
                    ? `${primaryThumb.width} × ${primaryThumb.height}`
                    : primaryThumb.resolution}{' '}
                  {primaryThumb.verified ? '· ✓ Verified' : ''}
                </span>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <a
                    href={primaryThumb.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ color: 'var(--accent-cyan)', textDecoration: 'none', fontWeight: 600 }}
                  >
                    View Original ↗
                  </a>
                  <a
                    href={buildDownloadHref(primaryThumb.url, primaryThumb.resolution)}
                    download={`pinterest_${data.pinId}_${primaryThumb.resolution}.jpg`}
                    className="btn btn-secondary btn-sm"
                    style={{ fontSize: '0.72rem', padding: '0.2rem 0.55rem', textDecoration: 'none' }}
                    data-testid="download-pinterest-thumb"
                  >
                    ⬇️ Download Preview
                  </a>
                </div>
              </div>
            </div>
          ) : (
            <div
              style={{
                padding: '2rem',
                borderRadius: 'var(--radius-sm)',
                border: '1px dashed var(--border-subtle)',
                textAlign: 'center',
                color: 'var(--text-secondary)',
                fontSize: '0.86rem'
              }}
            >
              No direct preview thumbnail was returned for this Pin. Try loading the standalone Pin embed above or open it directly on Pinterest.
            </div>
          )}

          <div
            style={{
              padding: '1rem',
              borderRadius: 'var(--radius-sm)',
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.65rem',
              fontSize: '0.84rem'
            }}
          >
            <div style={{ fontWeight: 700, color: 'var(--text-main)' }}>Pin Compliance &amp; Preview Summary</div>
            <p style={{ margin: 0, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              Snapora displays official public Pin metadata, verified preview thumbnails from <code>i.pinimg.com</code>, and optional sandboxed Pinterest embeds without scraping private boards or bypassing access controls.
            </p>
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.25rem' }}>
              <a
                href={data.canonicalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-primary btn-sm"
                style={{ textDecoration: 'none' }}
              >
                Open Pin on Pinterest ↗
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
