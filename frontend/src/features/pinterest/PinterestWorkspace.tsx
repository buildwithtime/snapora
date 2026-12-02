import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  PinterestWorkspaceRecord,
  PinterestResolutionStatus,
  PinterestResolutionError
} from './types.js';
import { resolvePinterestPin } from './services/pinterestApi.js';
import {
  loadPinterestRecords,
  savePinterestRecord,
  deletePinterestRecord,
  updatePinterestRecordUserFields,
  refreshPinterestRecord,
  clearAllPinterestRecords
} from './services/pinterestStorage.js';
import { PinterestUrlInput } from './components/PinterestUrlInput.js';
import { PinterestEmbedPreview } from './components/PinterestEmbedPreview.js';
import { PinterestMetadataCard } from './components/PinterestMetadataCard.js';
import { PinterestHistory } from './components/PinterestHistory.js';

export interface PinterestWorkspaceProps {
  initialUrl?: string;
  autoResolveInitialUrl?: boolean;
  onSwitchWorkspace?: (tab: 'instagram' | 'youtube' | 'tiktok', url?: string) => void;
}

export const PinterestWorkspace: React.FC<PinterestWorkspaceProps> = ({
  initialUrl,
  autoResolveInitialUrl = false,
  onSwitchWorkspace
}) => {
  const [status, setStatus] = useState<PinterestResolutionStatus>('idle');
  const [activeRecord, setActiveRecord] = useState<PinterestWorkspaceRecord | null>(null);
  const [error, setError] = useState<PinterestResolutionError | null>(null);
  const [history, setHistory] = useState<PinterestWorkspaceRecord[]>([]);
  const [batchProgress, setBatchProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastAutoResolvedRef = useRef<string | null>(null);

  useEffect(() => {
    const records = loadPinterestRecords();
    setHistory(records);
    if (records.length > 0 && !activeRecord) {
      setActiveRecord(records[0]);
      setStatus('resolved');
    }
  }, []);

  const handleCancel = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setBatchProgress(null);
    setStatus('cancelled');
    setError({
      code: 'CANCELLED',
      message: 'Pinterest resolution request was cancelled.'
    });
  }, []);

  const handleResolve = useCallback(async (url: string) => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;

    setStatus('resolving');
    setError(null);
    setBatchProgress(null);
    setBatchNotice(null);

    const result = await resolvePinterestPin(url, { signal: controller.signal });

    if (controller.signal.aborted) return;

    if (result.ok && result.data) {
      const saved = savePinterestRecord(result.data);
      setActiveRecord(saved);
      setStatus('resolved');
      setHistory(loadPinterestRecords());
    } else {
      setStatus('failed');
      setError(
        result.error || {
          code: 'RESOLUTION_FAILED',
          message: 'Unable to resolve Pin metadata from Pinterest.'
        }
      );
    }
  }, []);

  useEffect(() => {
    if (
      autoResolveInitialUrl &&
      initialUrl &&
      initialUrl.trim() &&
      lastAutoResolvedRef.current !== initialUrl.trim()
    ) {
      lastAutoResolvedRef.current = initialUrl.trim();
      void handleResolve(initialUrl.trim());
    }
  }, [autoResolveInitialUrl, initialUrl, handleResolve]);

  const handleResolveBatch = useCallback(async (urls: string[]) => {
    if (urls.length === 0) return;

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;

    setStatus('resolving');
    setError(null);
    setBatchNotice(null);

    let succeeded = 0;
    let failed = 0;
    let lastError: PinterestResolutionError | null = null;

    for (let i = 0; i < urls.length; i++) {
      if (controller.signal.aborted) return;
      setBatchProgress({ current: i + 1, total: urls.length });

      const result = await resolvePinterestPin(urls[i], { signal: controller.signal });
      if (controller.signal.aborted) return;

      if (result.ok && result.data) {
        succeeded++;
        const saved = savePinterestRecord(result.data);
        setActiveRecord(saved);
        setHistory(loadPinterestRecords());
      } else {
        failed++;
        lastError = result.error || null;
      }
    }

    setBatchProgress(null);

    if (succeeded > 0) {
      setStatus('resolved');
      setBatchNotice(
        failed > 0
          ? `Batch complete: resolved ${succeeded} Pin${succeeded === 1 ? '' : 's'} (${failed} failed).`
          : `Batch complete: resolved ${succeeded} Pinterest Pin${succeeded === 1 ? '' : 's'}.`
      );
    } else {
      setStatus('failed');
      setError(
        lastError || {
          code: 'RESOLUTION_FAILED',
          message: 'Unable to resolve the submitted Pinterest URLs.'
        }
      );
    }
  }, []);

  const handleSelectRecord = useCallback((record: PinterestWorkspaceRecord) => {
    setActiveRecord(record);
    setStatus('resolved');
    setError(null);
  }, []);

  const handleDeleteRecord = useCallback(
    (id: string) => {
      deletePinterestRecord(id);
      const updated = loadPinterestRecords();
      setHistory(updated);
      if (activeRecord?.id === id) {
        setActiveRecord(updated.length > 0 ? updated[0] : null);
        if (updated.length === 0) {
          setStatus('idle');
        }
      }
    },
    [activeRecord]
  );

  const handleSaveUserFields = useCallback(
    (notes?: string, tags?: string[], collections?: string[]) => {
      if (!activeRecord) return;
      const updated = updatePinterestRecordUserFields(activeRecord.id, { notes, tags, collections });
      if (updated) {
        setActiveRecord(updated);
        setHistory(loadPinterestRecords());
      }
    },
    [activeRecord]
  );

  const handleRefreshMetadata = useCallback(
    async (recordToRefresh?: PinterestWorkspaceRecord) => {
      const target = recordToRefresh || activeRecord;
      if (!target) return;

      const controller = new AbortController();
      abortControllerRef.current = controller;

      setStatus('resolving');
      setError(null);

      const result = await resolvePinterestPin(target.canonicalUrl, { signal: controller.signal });
      if (controller.signal.aborted) return;

      if (result.ok && result.data) {
        const refreshed = refreshPinterestRecord(target.id, result.data);
        if (refreshed) {
          setActiveRecord(refreshed);
          setStatus('resolved');
          setHistory(loadPinterestRecords());
        }
      } else {
        setStatus('failed');
        setError(
          result.error || {
            code: 'REFRESH_FAILED',
            message: 'Failed to refresh Pin metadata from Pinterest.'
          }
        );
      }
    },
    [activeRecord]
  );

  const handleClearAllHistory = useCallback(() => {
    clearAllPinterestRecords();
    setHistory([]);
    setActiveRecord(null);
    setStatus('idle');
    setError(null);
  }, []);

  return (
    <div style={{ marginTop: '0.5rem' }} data-testid="pinterest-workspace">
      {/* Workspace Header Notice */}
      <div
        className="glass-panel"
        style={{
          padding: '1.25rem 1.5rem',
          marginBottom: '1.75rem',
          borderRadius: 'var(--radius-md)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '1rem',
          borderLeft: '4px solid #e11d48'
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.2rem' }}>
            <span style={{ fontSize: '1.1rem' }}>📌</span>
            <h2 style={{ fontSize: '1.1rem', fontWeight: 700, margin: 0, color: 'var(--text-main)' }}>
              Pinterest Public Pin Workspace
            </h2>
          </div>
          <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', margin: 0 }}>
            Discover public Pinterest Pins &amp; pin.it shortlinks, verified preview thumbnails, and standalone embeds
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: '0.75rem',
              padding: '0.25rem 0.6rem',
              borderRadius: '20px',
              background: 'rgba(244, 63, 94, 0.12)',
              border: '1px solid rgba(244, 63, 94, 0.3)',
              color: 'var(--status-failed)',
              fontWeight: 600
            }}
          >
            Public Pins Only
          </span>
          <span
            style={{
              fontSize: '0.75rem',
              padding: '0.25rem 0.6rem',
              borderRadius: '20px',
              background: 'rgba(99, 102, 241, 0.12)',
              border: '1px solid rgba(99, 102, 241, 0.3)',
              color: 'var(--accent-indigo)',
              fontWeight: 600
            }}
          >
            30-Day Data Retention
          </span>
        </div>
      </div>

      {/* URL Input Form */}
      <PinterestUrlInput
        onResolve={handleResolve}
        onResolveBatch={handleResolveBatch}
        onCancel={handleCancel}
        isLoading={status === 'resolving'}
        activeCanonicalUrl={activeRecord?.canonicalUrl}
        initialUrl={initialUrl}
        onSwitchWorkspace={onSwitchWorkspace}
      />

      {batchNotice && (
        <div
          className="glass-panel"
          style={{
            padding: '0.85rem 1.25rem',
            marginBottom: '1.5rem',
            borderRadius: 'var(--radius-sm)',
            borderLeft: '4px solid var(--status-ready)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '0.75rem',
            fontSize: '0.85rem'
          }}
        >
          <span>✓ {batchNotice}</span>
          <button
            type="button"
            onClick={() => setBatchNotice(null)}
            className="btn btn-secondary btn-sm"
            style={{ fontSize: '0.74rem', padding: '0.2rem 0.5rem' }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Loading Indicator */}
      {status === 'resolving' && (
        <div
          className="glass-panel"
          style={{
            padding: '2rem',
            textAlign: 'center',
            marginBottom: '2rem',
            borderRadius: 'var(--radius-md)'
          }}
          data-testid="pinterest-loading-indicator"
        >
          <div
            style={{
              display: 'inline-block',
              width: '36px',
              height: '36px',
              border: '3px solid rgba(225, 29, 72, 0.2)',
              borderTopColor: '#e11d48',
              borderRadius: '50%',
              animation: 'spin 1s linear infinite',
              marginBottom: '1rem'
            }}
          />
          <h3 style={{ fontSize: '1.05rem', color: 'var(--text-main)', marginBottom: '0.3rem' }}>
            {batchProgress
              ? `Resolving Pin ${batchProgress.current} of ${batchProgress.total}...`
              : 'Resolving Pinterest Pin Metadata...'}
          </h3>
          <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            Validating Pin link and verifying official preview assets safely
          </p>
        </div>
      )}

      {/* Error State */}
      {status === 'failed' && error && (
        <div
          className="glass-panel"
          style={{
            padding: '1.5rem',
            marginBottom: '2rem',
            borderRadius: 'var(--radius-md)',
            borderLeft: '4px solid var(--status-failed)'
          }}
          role="alert"
          data-testid="pinterest-error-banner"
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.5rem' }}>
            <span style={{ fontSize: '1.3rem' }}>⚠️</span>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700, margin: 0, color: 'var(--status-failed)' }}>
              Resolution Error ({error.code})
            </h3>
          </div>
          <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
            {error.message}
          </p>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setStatus(activeRecord ? 'resolved' : 'idle');
            }}
            className="btn btn-secondary"
            style={{ fontSize: '0.82rem', padding: '0.4rem 0.85rem' }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Resolved Pin Sections */}
      {activeRecord && (
        <>
          <PinterestEmbedPreview data={activeRecord.data} />
          <PinterestMetadataCard
            data={activeRecord.data}
            notes={activeRecord.notes}
            tags={activeRecord.tags}
            collections={activeRecord.collections}
            onSaveUserFields={handleSaveUserFields}
            onRefreshMetadata={() => handleRefreshMetadata(activeRecord)}
            isRefreshing={status === 'resolving'}
          />
        </>
      )}

      {/* Workspace History */}
      <PinterestHistory
        records={history}
        onSelectRecord={handleSelectRecord}
        onDeleteRecord={handleDeleteRecord}
        onRefreshRecord={handleRefreshMetadata}
        onClearAll={handleClearAllHistory}
        activeRecordId={activeRecord?.id}
      />
    </div>
  );
};
