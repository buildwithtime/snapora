import React, { useState, useMemo } from 'react';
import { useQueue } from '../context/QueueContext.js';
import { JobItem } from './JobItem.js';

type StatusFilter = 'all' | 'ready' | 'pending' | 'failed';

export const QueueList: React.FC = () => {
  const { state } = useQueue();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const counts = useMemo(() => {
    const ready = state.jobs.filter((j) => j.status === 'ready' || j.status === 'preview_ready').length;
    const pending = state.jobs.filter(
      (j) => j.status === 'queued' || j.status === 'fetching' || j.status === 'validating'
    ).length;
    const failed = state.jobs.filter((j) => j.status === 'failed').length;
    return { all: state.jobs.length, ready, pending, failed };
  }, [state.jobs]);

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return state.jobs.filter((job) => {
      if (statusFilter === 'ready' && job.status !== 'ready' && job.status !== 'preview_ready') {
        return false;
      }
      if (
        statusFilter === 'pending' &&
        job.status !== 'queued' &&
        job.status !== 'fetching' &&
        job.status !== 'validating'
      ) {
        return false;
      }
      if (statusFilter === 'failed' && job.status !== 'failed') {
        return false;
      }
      if (q) {
        const haystack = [job.shortcode, job.author || '', job.title || '', job.normalizedUrl]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [state.jobs, statusFilter, searchQuery]);

  if (state.jobs.length === 0) {
    return (
      <div
        className="glass-panel"
        style={{
          padding: '3rem 2rem',
          textAlign: 'center',
          color: 'var(--text-secondary)'
        }}
      >
        <div style={{ fontSize: '2.5rem', marginBottom: '0.75rem' }}>📥</div>
        <h3 style={{ fontSize: '1.1rem', fontWeight: 600, color: 'var(--text-main)', marginBottom: '0.4rem' }}>
          Queue is Empty
        </h3>
        <p style={{ fontSize: '0.85rem', maxWidth: '420px', margin: '0 auto', color: 'var(--text-muted)' }}>
          Paste public Instagram post, Reel, or carousel links into the box above to begin sequential queue processing.
        </p>
      </div>
    );
  }

  return (
    <div>
      {state.jobs.length > 1 && (
        <div
          className="glass-panel"
          data-testid="queue-filter-bar"
          style={{
            padding: '0.65rem 1rem',
            marginBottom: '0.85rem',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.6rem',
            borderRadius: 'var(--radius-sm)'
          }}
        >
          <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }} role="group" aria-label="Filter queue jobs">
            {(
              [
                ['all', `All (${counts.all})`],
                ['ready', `Ready (${counts.ready})`],
                ['pending', `Queued/Active (${counts.pending})`],
                ['failed', `Failed (${counts.failed})`]
              ] as Array<[StatusFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`btn btn-sm ${statusFilter === key ? 'btn-primary' : 'btn-secondary'}`}
                style={{ fontSize: '0.74rem', padding: '0.25rem 0.65rem', borderRadius: '14px' }}
              >
                {label}
              </button>
            ))}
          </div>

          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by @author, code, title..."
            aria-label="Search queue jobs"
            style={{
              padding: '0.35rem 0.7rem',
              borderRadius: '6px',
              background: 'var(--bg-input)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-main)',
              fontSize: '0.78rem',
              minWidth: '210px',
              outline: 'none'
            }}
          />
        </div>
      )}

      {filteredJobs.length === 0 ? (
        <div
          className="glass-panel"
          style={{
            padding: '2rem 1.5rem',
            textAlign: 'center',
            color: 'var(--text-secondary)',
            fontSize: '0.86rem'
          }}
        >
          No queue items match your current filter.{' '}
          <button
            type="button"
            onClick={() => {
              setStatusFilter('all');
              setSearchQuery('');
            }}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--accent-cyan)',
              cursor: 'pointer',
              fontWeight: 600,
              textDecoration: 'underline'
            }}
          >
            Reset filters
          </button>
        </div>
      ) : (
        filteredJobs.map((job) => <JobItem key={job.id} job={job} />)
      )}
    </div>
  );
};
