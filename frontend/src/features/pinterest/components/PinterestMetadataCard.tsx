import React, { useState } from 'react';
import { PinterestResolvedData } from '../types.js';

interface PinterestMetadataCardProps {
  data: PinterestResolvedData;
  notes?: string;
  tags?: string[];
  collections?: string[];
  onSaveUserFields?: (notes?: string, tags?: string[], collections?: string[]) => void;
  onRefreshMetadata?: () => void;
  isRefreshing?: boolean;
}

export const PinterestMetadataCard: React.FC<PinterestMetadataCardProps> = ({
  data,
  notes: initialNotes = '',
  tags: initialTags = [],
  collections: initialCollections = [],
  onSaveUserFields,
  onRefreshMetadata,
  isRefreshing = false
}) => {
  const [notes, setNotes] = useState(initialNotes);
  const [tagInput, setTagInput] = useState('');
  const [tags, setTags] = useState<string[]>(initialTags);
  const [collectionInput, setCollectionInput] = useState(initialCollections.join(', '));
  const [showEditor, setShowEditor] = useState(false);
  const [savedFeedback, setSavedFeedback] = useState(false);
  const [copiedFeedback, setCopiedFeedback] = useState(false);

  const { title, author, authorUrl, canonicalUrl, pinId, metadataCapability, metadataExpiresAt, isExpired } = data;

  const handleAddTag = (e: React.KeyboardEvent | React.MouseEvent) => {
    if ('key' in e && e.key !== 'Enter') return;
    e.preventDefault();
    const trimmed = tagInput.trim().toLowerCase().replace(/^#/, '');
    if (trimmed && !tags.includes(trimmed)) {
      setTags([...tags, trimmed]);
      setTagInput('');
    }
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setTags(tags.filter((t) => t !== tagToRemove));
  };

  const handleSaveUserFields = () => {
    const parsedCollections = collectionInput
      .split(',')
      .map((c) => c.trim())
      .filter((c) => c.length > 0);

    onSaveUserFields?.(notes, tags, parsedCollections);
    setSavedFeedback(true);
    setTimeout(() => setSavedFeedback(false), 2000);
  };

  const handleCopyJson = () => {
    const exportPayload = {
      pinId,
      title,
      author,
      canonicalUrl,
      metadataCapability,
      metadataExpiresAt,
      notes,
      tags,
      collections: collectionInput
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)
    };
    navigator.clipboard?.writeText(JSON.stringify(exportPayload, null, 2));
    setCopiedFeedback(true);
    setTimeout(() => setCopiedFeedback(false), 2000);
  };

  const formattedExpiration = React.useMemo(() => {
    if (!metadataExpiresAt) return null;
    const date = new Date(metadataExpiresAt);
    return isNaN(date.getTime()) ? null : date.toLocaleDateString();
  }, [metadataExpiresAt]);

  return (
    <div
      className="glass-panel"
      style={{
        padding: '1.75rem',
        marginBottom: '2rem',
        borderRadius: 'var(--radius-md)'
      }}
      data-testid="pinterest-metadata-card"
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
        <div style={{ flex: '1 1 320px' }}>
          <h3 style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-main)', margin: '0 0 0.4rem 0' }}>
            {title}
          </h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
            <span style={{ fontFamily: 'monospace' }}>Pin #{pinId}</span>
            {author && (
              authorUrl ? (
                <a
                  href={authorUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: 'var(--accent-cyan)', textDecoration: 'none', fontWeight: 600 }}
                >
                  @{author} ↗
                </a>
              ) : (
                <span>@{author}</span>
              )
            )}
            {formattedExpiration && (
              <span
                style={{
                  fontSize: '0.74rem',
                  padding: '0.15rem 0.5rem',
                  borderRadius: '10px',
                  background: isExpired ? 'rgba(244, 63, 94, 0.12)' : 'rgba(99, 102, 241, 0.12)',
                  color: isExpired ? 'var(--status-failed)' : 'var(--accent-indigo)'
                }}
              >
                {isExpired ? 'Metadata Expired' : `Expires ${formattedExpiration}`}
              </span>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          {onRefreshMetadata && (
            <button
              type="button"
              onClick={onRefreshMetadata}
              disabled={isRefreshing}
              className="btn btn-secondary btn-sm"
            >
              {isRefreshing ? 'Refreshing...' : '🔄 Refresh'}
            </button>
          )}
          <button type="button" onClick={handleCopyJson} className="btn btn-secondary btn-sm">
            {copiedFeedback ? '✓ Copied JSON' : '📋 Copy JSON'}
          </button>
          <button
            type="button"
            onClick={() => setShowEditor((prev) => !prev)}
            className="btn btn-secondary btn-sm"
          >
            {showEditor ? 'Hide Notes' : '✏️ Notes & Tags'}
          </button>
        </div>
      </div>

      {showEditor && (
        <div
          style={{
            marginTop: '1.25rem',
            paddingTop: '1.1rem',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.85rem'
          }}
        >
          <div>
            <label
              htmlFor="pinterest-notes"
              style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.35rem' }}
            >
              Personal Notes (Preserved across 30-day metadata refreshes)
            </label>
            <textarea
              id="pinterest-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              placeholder="Add project ideas, design notes, or references..."
              style={{
                width: '100%',
                padding: '0.6rem 0.85rem',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-input)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-main)',
                fontSize: '0.86rem',
                resize: 'vertical'
              }}
            />
          </div>

          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 220px' }}>
              <label
                htmlFor="pinterest-tag-input"
                style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.35rem' }}
              >
                Tags
              </label>
              <div style={{ display: 'flex', gap: '0.4rem' }}>
                <input
                  id="pinterest-tag-input"
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={handleAddTag}
                  placeholder="Add tag & press Enter"
                  style={{
                    flex: 1,
                    padding: '0.45rem 0.7rem',
                    borderRadius: '6px',
                    background: 'var(--bg-input)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-main)',
                    fontSize: '0.82rem'
                  }}
                />
                <button type="button" onClick={handleAddTag} className="btn btn-secondary btn-sm">
                  Add
                </button>
              </div>
              {tags.length > 0 && (
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginTop: '0.45rem' }}>
                  {tags.map((t) => (
                    <span
                      key={t}
                      style={{
                        fontSize: '0.74rem',
                        padding: '0.15rem 0.45rem',
                        borderRadius: '10px',
                        background: 'var(--surface-subtle)',
                        border: '1px solid var(--border-subtle)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.3rem'
                      }}
                    >
                      #{t}
                      <button
                        type="button"
                        onClick={() => handleRemoveTag(t)}
                        aria-label={`Remove tag ${t}`}
                        style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0 }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div style={{ flex: '1 1 220px' }}>
              <label
                htmlFor="pinterest-collections"
                style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '0.35rem' }}
              >
                Collections (comma-separated)
              </label>
              <input
                id="pinterest-collections"
                type="text"
                value={collectionInput}
                onChange={(e) => setCollectionInput(e.target.value)}
                placeholder="UI Inspiration, Packaging, Typography"
                style={{
                  width: '100%',
                  padding: '0.45rem 0.7rem',
                  borderRadius: '6px',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-main)',
                  fontSize: '0.82rem'
                }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '0.6rem' }}>
            {savedFeedback && (
              <span style={{ fontSize: '0.8rem', color: 'var(--status-ready)', fontWeight: 600 }}>
                ✓ Saved locally
              </span>
            )}
            <button type="button" onClick={handleSaveUserFields} className="btn btn-primary btn-sm">
              Save Notes &amp; Tags
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
