import React from 'react';
import { PinterestWorkspaceRecord } from '../types.js';

interface PinterestHistoryProps {
  records: PinterestWorkspaceRecord[];
  onSelectRecord: (record: PinterestWorkspaceRecord) => void;
  onDeleteRecord: (id: string) => void;
  onRefreshRecord: (record: PinterestWorkspaceRecord) => void;
  onClearAll: () => void;
  activeRecordId?: string;
}

export const PinterestHistory: React.FC<PinterestHistoryProps> = ({
  records,
  onSelectRecord,
  onDeleteRecord,
  onRefreshRecord,
  onClearAll,
  activeRecordId
}) => {
  const handleExportAllJson = () => {
    const payload = records.map((r) => ({
      pinId: r.pinId,
      canonicalUrl: r.canonicalUrl,
      title: r.data.title,
      author: r.data.author,
      thumbnails: r.data.thumbnails,
      notes: r.notes,
      tags: r.tags,
      collections: r.collections
    }));
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `snapora-pinterest-history-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (records.length === 0) {
    return (
      <div
        className="glass-panel"
        style={{
          padding: '1.75rem',
          borderRadius: 'var(--radius-md)',
          textAlign: 'center'
        }}
        data-testid="pinterest-history-empty"
      >
        <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.5rem', color: 'var(--text-main)' }}>
          Workspace History
        </h3>
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
          No Pinterest Pins in your workspace history yet. Resolved Pins and your personal notes will appear here.
        </p>
      </div>
    );
  }

  return (
    <div
      className="glass-panel"
      style={{
        padding: '1.75rem',
        borderRadius: 'var(--radius-md)'
      }}
      data-testid="pinterest-history"
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1.25rem',
          flexWrap: 'wrap',
          gap: '0.5rem'
        }}
      >
        <div>
          <h3 style={{ fontSize: '1.05rem', fontWeight: 700, margin: 0, color: 'var(--text-main)' }}>
            Workspace History
          </h3>
          <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', margin: '0.2rem 0 0 0' }}>
            Previously resolved Pinterest Pins stored locally in your browser
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: '0.75rem',
              padding: '0.2rem 0.5rem',
              borderRadius: '12px',
              background: 'var(--surface-subtle)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)'
            }}
          >
            {records.length} {records.length === 1 ? 'Item' : 'Items'}
          </span>
          <button
            type="button"
            onClick={handleExportAllJson}
            className="btn btn-secondary"
            style={{ fontSize: '0.76rem', padding: '0.3rem 0.65rem' }}
          >
            📦 Export JSON
          </button>
          <button
            type="button"
            onClick={onClearAll}
            className="btn btn-secondary"
            style={{ fontSize: '0.76rem', padding: '0.3rem 0.65rem' }}
          >
            Clear History
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        {records.map((record) => {
          const { id, data, notes, tags } = record;
          const isSelected = activeRecordId === id;
          const thumbUrl = data.thumbnails?.[0]?.url;

          return (
            <div
              key={id}
              data-testid={`pinterest-history-item-${record.pinId}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '1rem',
                padding: '0.85rem 1rem',
                borderRadius: 'var(--radius-sm)',
                background: isSelected ? 'rgba(99, 102, 241, 0.12)' : 'var(--surface-subtle)',
                border: `1px solid ${isSelected ? 'var(--accent-indigo)' : 'var(--border-subtle)'}`,
                flexWrap: 'wrap'
              }}
            >
              {thumbUrl && (
                <img
                  src={thumbUrl}
                  alt={data.title}
                  style={{
                    width: '56px',
                    height: '56px',
                    objectFit: 'cover',
                    borderRadius: '6px',
                    flexShrink: 0
                  }}
                />
              )}

              <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                <button
                  type="button"
                  onClick={() => onSelectRecord(record)}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    textAlign: 'left',
                    color: 'var(--text-main)',
                    fontWeight: 700,
                    fontSize: '0.92rem',
                    cursor: 'pointer',
                    display: 'block',
                    width: '100%',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap'
                  }}
                >
                  {data.title}
                </button>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                  Pin #{record.pinId} {data.author ? `· @${data.author}` : ''}
                  {notes ? ' · 📝 Has Notes' : ''}
                  {tags && tags.length > 0 ? ` · ${tags.map((t) => `#${t}`).join(' ')}` : ''}
                </div>
              </div>

              <div style={{ display: 'flex', gap: '0.45rem', flexShrink: 0 }}>
                <button
                  type="button"
                  onClick={() => onSelectRecord(record)}
                  className="btn btn-secondary btn-sm"
                >
                  Open
                </button>
                <button
                  type="button"
                  onClick={() => onRefreshRecord(record)}
                  className="btn btn-secondary btn-sm"
                  title="Refresh Pin metadata"
                >
                  🔄
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteRecord(id)}
                  className="btn btn-outline-danger btn-sm"
                  title="Delete from history"
                >
                  ✕
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
