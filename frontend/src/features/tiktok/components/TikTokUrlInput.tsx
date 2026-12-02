import React, { useState, useEffect, useRef, useMemo } from 'react';
import { universalPlatformRegistry } from '../../../utils/platformDetector.js';

interface TikTokUrlInputProps {
  onResolve: (url: string) => Promise<void>;
  onResolveBatch?: (urls: string[]) => Promise<void>;
  onCancel: () => void;
  isLoading: boolean;
  activeCanonicalUrl?: string;
  initialUrl?: string;
  onSwitchWorkspace?: (tab: 'instagram' | 'youtube' | 'pinterest', url?: string) => void;
}

export const TikTokUrlInput: React.FC<TikTokUrlInputProps> = ({
  onResolve,
  onResolveBatch,
  onCancel,
  isLoading,
  activeCanonicalUrl,
  initialUrl,
  onSwitchWorkspace
}) => {
  const [mode, setMode] = useState<'single' | 'batch'>('single');
  const [inputUrl, setInputUrl] = useState('');
  const [batchText, setBatchText] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [detectedFormat, setDetectedFormat] = useState<string | null>(null);
  const [crossPlatformTarget, setCrossPlatformTarget] = useState<{
    tab: 'instagram' | 'youtube' | 'pinterest';
    url: string;
  } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (initialUrl && initialUrl.trim()) {
      setMode('single');
      setInputUrl(initialUrl.trim());
    }
  }, [initialUrl]);

  useEffect(() => {
    if (mode !== 'single') return;
    const trimmed = inputUrl.trim();
    if (!trimmed) {
      setValidationError(null);
      setDetectedFormat(null);
      setCrossPlatformTarget(null);
      return;
    }

    try {
      const detectResult = universalPlatformRegistry.detectPlatform(trimmed);

      if (
        detectResult.platformId === 'instagram' ||
        detectResult.platformId === 'youtube' ||
        detectResult.platformId === 'pinterest'
      ) {
        setCrossPlatformTarget({ tab: detectResult.platformId, url: trimmed });
      } else {
        setCrossPlatformTarget(null);
      }

      if (detectResult.platformId !== 'tiktok') {
        setValidationError(
          'Please enter a TikTok video link (e.g. tiktok.com/@user/video/..., vm.tiktok.com/..., or /t/...)'
        );
        setDetectedFormat(null);
        return;
      }

      if (!detectResult.matched || detectResult.error) {
        setValidationError(detectResult.error || 'Invalid TikTok video URL structure.');
        setDetectedFormat(null);
        return;
      }

      setValidationError(null);
      if (trimmed.includes('vm.tiktok.com') || trimmed.includes('vt.tiktok.com') || trimmed.includes('/t/')) {
        setDetectedFormat('TikTok Shortlink');
      } else {
        setDetectedFormat('Canonical TikTok Video');
      }
    } catch {
      setValidationError('Please enter a valid URL.');
      setDetectedFormat(null);
      setCrossPlatformTarget(null);
    }
  }, [inputUrl, mode]);

  const batchAnalysis = useMemo(() => {
    if (!batchText.trim()) {
      return { validUrls: [] as string[], invalidLines: [] as string[], duplicateCount: 0 };
    }
    const tokens = batchText
      .split(/(?:\r?\n|,|\s)+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const seen = new Set<string>();
    const validUrls: string[] = [];
    const invalidLines: string[] = [];
    let duplicateCount = 0;

    for (const token of tokens) {
      const res = universalPlatformRegistry.detectPlatform(token);
      if (res.matched && res.platformId === 'tiktok' && res.info?.canonicalUrl) {
        if (seen.has(res.info.canonicalUrl)) {
          duplicateCount++;
        } else {
          seen.add(res.info.canonicalUrl);
          validUrls.push(res.info.canonicalUrl);
        }
      } else {
        invalidLines.push(token);
      }
    }

    return { validUrls, invalidLines, duplicateCount };
  }, [batchText]);

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isLoading) return;

    if (mode === 'batch') {
      if (batchAnalysis.validUrls.length === 0) return;
      if (onResolveBatch) {
        await onResolveBatch(batchAnalysis.validUrls);
      } else {
        for (const url of batchAnalysis.validUrls) {
          await onResolve(url);
        }
      }
      return;
    }

    const trimmed = inputUrl.trim();
    if (!trimmed) return;

    if (activeCanonicalUrl && trimmed === activeCanonicalUrl) {
      setValidationError('This TikTok video is already loaded in the workspace.');
      return;
    }

    const detectResult = universalPlatformRegistry.detectPlatform(trimmed);
    if (!detectResult.matched || detectResult.platformId !== 'tiktok' || !detectResult.info?.canonicalUrl) {
      setValidationError(detectResult.error || 'Please enter a supported TikTok video URL.');
      return;
    }

    setValidationError(null);
    await onResolve(detectResult.info.canonicalUrl);
  };

  const handlePaste = async () => {
    try {
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text) {
          const lines = text.trim().split(/(?:\r?\n)+/).filter(Boolean);
          if (lines.length > 1 || mode === 'batch') {
            setMode('batch');
            setBatchText((prev) => (prev.trim() ? `${prev.trim()}\n${text.trim()}` : text.trim()));
            textareaRef.current?.focus();
          } else {
            setInputUrl(text.trim());
            inputRef.current?.focus();
          }
        }
      }
    } catch {
      inputRef.current?.focus();
    }
  };

  const handleClear = () => {
    if (mode === 'batch') {
      setBatchText('');
      textareaRef.current?.focus();
    } else {
      setInputUrl('');
      setValidationError(null);
      setDetectedFormat(null);
      setCrossPlatformTarget(null);
      inputRef.current?.focus();
    }
  };

  return (
    <div
      className="glass-panel"
      style={{
        padding: '1.75rem',
        marginBottom: '2rem',
        borderRadius: 'var(--radius-md)'
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '1rem',
          flexWrap: 'wrap',
          gap: '0.65rem'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '1.25rem' }} role="img" aria-label="TikTok">
            🎵
          </span>
          <h2 style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0, color: 'var(--text-main)' }}>
            TikTok Video Resolver
          </h2>
          {onResolveBatch && (
            <div
              style={{
                display: 'inline-flex',
                padding: '0.18rem',
                borderRadius: '8px',
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border-subtle)',
                gap: '0.2rem'
              }}
              role="group"
              aria-label="TikTok Input Mode"
            >
              <button
                type="button"
                onClick={() => setMode('single')}
                disabled={isLoading}
                data-testid="tt-mode-single"
                className={`btn btn-sm ${mode === 'single' ? 'btn-primary' : 'btn-secondary'}`}
                style={{ fontSize: '0.72rem', padding: '0.22rem 0.6rem', borderRadius: '6px' }}
              >
                Single Video
              </button>
              <button
                type="button"
                onClick={() => {
                  if (inputUrl.trim() && !batchText.trim()) {
                    setBatchText(inputUrl.trim());
                  }
                  setMode('batch');
                }}
                disabled={isLoading}
                data-testid="tt-mode-batch"
                className={`btn btn-sm ${mode === 'batch' ? 'btn-primary' : 'btn-secondary'}`}
                style={{ fontSize: '0.72rem', padding: '0.22rem 0.6rem', borderRadius: '6px' }}
              >
                Multi-Link Batch
              </button>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            type="button"
            onClick={handlePaste}
            disabled={isLoading}
            className="btn btn-secondary"
            style={{ padding: '0.4rem 0.8rem', fontSize: '0.82rem' }}
            title="Paste from clipboard"
          >
            📋 Paste
          </button>
          {(mode === 'single' ? inputUrl : batchText) && (
            <button
              type="button"
              onClick={handleClear}
              disabled={isLoading}
              className="btn btn-secondary"
              style={{ padding: '0.4rem 0.8rem', fontSize: '0.82rem' }}
              title="Clear input"
            >
              ✕ Clear
            </button>
          )}
        </div>
      </div>

      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        {mode === 'single' ? (
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 300px', position: 'relative' }}>
              <input
                ref={inputRef}
                type="text"
                value={inputUrl}
                onChange={(e) => setInputUrl(e.target.value)}
                placeholder="Paste TikTok URL (e.g. https://www.tiktok.com/@user/video/... or https://vm.tiktok.com/...)"
                disabled={isLoading}
                style={{
                  width: '100%',
                  padding: '0.8rem 1rem',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-input)',
                  border: `1px solid ${
                    validationError
                      ? 'var(--status-failed)'
                      : detectedFormat
                      ? 'var(--status-ready)'
                      : 'var(--border-subtle)'
                  }`,
                  color: 'var(--text-main)',
                  fontSize: '0.95rem',
                  outline: 'none',
                  transition: 'var(--transition)'
                }}
                aria-label="TikTok video URL"
                aria-invalid={Boolean(validationError)}
              />
            </div>

            {isLoading ? (
              <button
                type="button"
                onClick={onCancel}
                className="btn btn-secondary"
                style={{
                  background: 'rgba(244, 63, 94, 0.15)',
                  borderColor: 'var(--status-failed)',
                  color: 'var(--status-failed)'
                }}
              >
                🛑 Cancel
              </button>
            ) : (
              <button
                type="submit"
                disabled={!inputUrl.trim() || Boolean(validationError)}
                className="btn btn-primary"
                style={{ minWidth: '140px' }}
              >
                Resolve TikTok
              </button>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
            <textarea
              ref={textareaRef}
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              placeholder="Paste multiple TikTok video URLs (one per line)...&#10;https://www.tiktok.com/@scout2015/video/6718335390845095173&#10;https://vm.tiktok.com/ZM8abcdef/"
              rows={4}
              disabled={isLoading}
              aria-label="Multiple TikTok video URLs"
              data-testid="tt-batch-textarea"
              style={{
                width: '100%',
                padding: '0.8rem 1rem',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-main)',
                fontSize: '0.9rem',
                fontFamily: 'inherit',
                resize: 'vertical',
                outline: 'none',
                lineHeight: 1.55
              }}
            />

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: '0.5rem'
              }}
            >
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', fontSize: '0.78rem' }}>
                {batchAnalysis.validUrls.length > 0 && (
                  <span style={{ color: 'var(--status-ready)', fontWeight: 600 }}>
                    ✓ {batchAnalysis.validUrls.length} valid TikTok{' '}
                    {batchAnalysis.validUrls.length === 1 ? 'link' : 'links'}
                  </span>
                )}
                {batchAnalysis.invalidLines.length > 0 && (
                  <span style={{ color: 'var(--status-failed)' }}>
                    ⚠️ {batchAnalysis.invalidLines.length} unsupported skipped
                  </span>
                )}
              </div>

              {isLoading ? (
                <button
                  type="button"
                  onClick={onCancel}
                  className="btn btn-secondary"
                  style={{
                    background: 'rgba(244, 63, 94, 0.15)',
                    borderColor: 'var(--status-failed)',
                    color: 'var(--status-failed)'
                  }}
                >
                  🛑 Cancel Batch
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={batchAnalysis.validUrls.length === 0}
                  className="btn btn-primary"
                  data-testid="tt-batch-submit"
                >
                  Resolve All ({batchAnalysis.validUrls.length})
                </button>
              )}
            </div>
          </div>
        )}

        {mode === 'single' && crossPlatformTarget && onSwitchWorkspace && (
          <div
            style={{
              padding: '0.55rem 0.85rem',
              borderRadius: 'var(--radius-sm)',
              background: 'rgba(99, 102, 241, 0.08)',
              border: '1px solid rgba(99, 102, 241, 0.25)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.5rem',
              fontSize: '0.8rem',
              flexWrap: 'wrap'
            }}
          >
            <span>
              Detected{' '}
              {crossPlatformTarget.tab === 'pinterest'
                ? 'Pinterest'
                : crossPlatformTarget.tab === 'youtube'
                ? 'YouTube'
                : 'Instagram'}{' '}
              URL. Open in its workspace?
            </span>
            <button
              type="button"
              onClick={() => onSwitchWorkspace(crossPlatformTarget.tab, crossPlatformTarget.url)}
              className="btn btn-secondary btn-sm"
            >
              Switch to{' '}
              {crossPlatformTarget.tab === 'pinterest'
                ? 'Pinterest'
                : crossPlatformTarget.tab === 'youtube'
                ? 'YouTube'
                : 'Instagram'}{' '}
              ↗
            </button>
          </div>
        )}

        {mode === 'single' && validationError && (
          <div
            style={{
              fontSize: '0.84rem',
              color: 'var(--status-failed)',
              display: 'flex',
              alignItems: 'center',
              gap: '0.4rem'
            }}
            role="alert"
          >
            <span>⚠️</span> {validationError}
          </div>
        )}

        {mode === 'single' && detectedFormat && !validationError && (
          <div
            style={{
              fontSize: '0.82rem',
              color: 'var(--status-ready)',
              display: 'flex',
              alignItems: 'center',
              gap: '0.4rem'
            }}
          >
            <span>✓</span> Detected: <strong>{detectedFormat}</strong>
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.25rem' }}>
          <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Supported:</span>
          {['/@user/video/{id}', 'vm.tiktok.com/', 'vt.tiktok.com/', '/t/'].map((format) => (
            <span
              key={format}
              style={{
                fontSize: '0.72rem',
                padding: '0.15rem 0.45rem',
                borderRadius: '4px',
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
                fontFamily: 'monospace'
              }}
            >
              {format}
            </span>
          ))}
          <span
            style={{
              fontSize: '0.72rem',
              padding: '0.15rem 0.45rem',
              borderRadius: '4px',
              background: 'rgba(244, 63, 94, 0.08)',
              border: '1px solid rgba(244, 63, 94, 0.2)',
              color: 'var(--status-failed)'
            }}
          >
            Profiles/Feeds Unsupported
          </span>
        </div>
      </form>
    </div>
  );
};

