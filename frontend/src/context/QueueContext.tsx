import React, { createContext, useContext, useReducer, useEffect, useRef, useState } from 'react';
import { QueueJob, QueueState, QueueAction, MediaItem, CarouselItem, DownloadMode, ResolutionStatus, PreviewData } from '../types/queue.js';
import { parseBatchUrls } from '../utils/urlValidator.js';
import { saveJobsToStorage, loadJobsFromStorage } from '../utils/storage.js';
import { resolveClientMock } from '../utils/mockResolver.js';
import { generateMediaFilename, FilenameCollisionTracker } from '../utils/filenameGenerator.js';
import { buildAndDownloadZip, ZipResult, MAX_ZIP_ITEMS } from '../utils/zipDownloader.js';
import { triggerManagedBlobDownload } from '../utils/blobLifecycle.js';
import { addRecentDownload } from '../utils/recentHistory.js';
import { safeFetchJson } from '../utils/apiClient.js';
import { ClientRequestScheduler } from '../utils/requestScheduler.js';

export interface DownloadAllOptions {
  retryFailedOnly?: boolean;
  mode?: DownloadMode;
  targetJobIds?: string[];
}

interface QueueContextType {
  state: QueueState;
  userAccessToken: string;
  setUserAccessToken: (token: string) => void;
  downloadMode: DownloadMode;
  setDownloadMode: (mode: DownloadMode) => void;
  addUrls: (rawText: string) => { addedCount: number; duplicateCount: number; invalidCount: number; addedJobIds: string[] };
  pauseQueue: () => void;
  resumeQueue: () => void;
  retryJob: (jobId: string) => void;
  removeJob: (jobId: string) => void;
  clearCompleted: () => void;
  clearFailed: () => void;
  triggerDownload: (media: MediaItem) => void;
  downloadMediaItem: (jobId: string, item: MediaItem | CarouselItem) => Promise<boolean>;
  downloadAll: (jobId?: string, options?: DownloadAllOptions) => Promise<void>;
  downloadItemsAsZip: (
    items: Array<{ jobId: string; item: MediaItem | CarouselItem }>,
    archivePrefix?: string
  ) => Promise<ZipResult>;
  cancelDownloadAll: () => void;
  isCrossTabSupported: boolean;
}

const isTestMode = (import.meta as any).env?.MODE === 'test';
const rawPacing = (import.meta as any).env?.VITE_QUEUE_PACING_MS;
const parsedPacing = rawPacing !== undefined && rawPacing !== '' ? parseInt(rawPacing, 10) : NaN;
const defaultMinPacingMs = !isNaN(parsedPacing) && parsedPacing >= 0
  ? parsedPacing
  : (isTestMode ? 0 : 50);

export function createRequestScheduler(): ClientRequestScheduler {
  return new ClientRequestScheduler({
    bucketCapacity: 10,
    refillIntervalMs: isTestMode ? 0 : 2000,
    rollingWindowMax: 28,
    rollingWindowMs: 60000,
    minPacingMs: defaultMinPacingMs
  });
}

const QueueContext = createContext<QueueContextType | undefined>(undefined);

export function queueReducer(state: QueueState, action: QueueAction): QueueState {
  switch (action.type) {
    case 'HYDRATE_STATE':
      return {
        ...state,
        jobs: action.payload.jobs.map((j) => ({
          ...j,
          contentId: j.contentId || j.shortcode,
          platform: j.platform || 'instagram'
        })),
        activeJobId: null
      };

    case 'ADD_JOBS': {
      const now = Date.now();
      const newJobs: QueueJob[] = action.payload.map((item, index) => ({
        id: item.id || `job_${now}_${index}_${Math.random().toString(36).slice(2, 7)}`,
        url: item.url,
        normalizedUrl: item.normalizedUrl,
        shortcode: item.shortcode,
        contentId: item.contentId || item.shortcode,
        platform: item.platform || 'instagram',
        mediaType: item.mediaType,
        status: 'queued',
        resolutionStatus: 'url_validated',
        createdAt: now + index,
        retryCount: 0
      }));

      return {
        ...state,
        jobs: [...state.jobs, ...newJobs]
      };
    }

    case 'START_JOB':
      return {
        ...state,
        activeJobId: action.payload.jobId,
        jobs: state.jobs.map((job) =>
          job.id === action.payload.jobId
            ? { ...job, status: 'fetching', startedAt: Date.now() }
            : job
        )
      };

    case 'JOB_SUCCESS':
      return {
        ...state,
        activeJobId: null,
        jobs: state.jobs.map((job) =>
          job.id === action.payload.jobId
            ? {
                ...job,
                status: action.payload.downloadAvailable === false ? 'preview_ready' : 'ready',
                resolutionStatus:
                  action.payload.resolutionStatus ||
                  (action.payload.downloadAvailable === false
                    ? 'live_preview_retrieved'
                    : 'media_download_available'),
                completedAt: Date.now(),
                platform: action.payload.platform || job.platform || 'instagram',
                contentId: action.payload.contentId || job.contentId || job.shortcode,
                media: action.payload.media,
                carouselItems: action.payload.carouselItems,
                title: action.payload.title,
                author: action.payload.author,
                takenAt: action.payload.takenAt,
                provider: action.payload.provider,
                downloadAvailable: action.payload.downloadAvailable ?? true,
                disclaimer: action.payload.disclaimer,
                preview: action.payload.preview,
                error: undefined,
                isAutoRetrying: false,
                autoRetryCount: 0,
                nextRetryAt: undefined
              }
            : job
        )
      };

    case 'UPDATE_JOB_PROGRESS':
      return {
        ...state,
        jobs: state.jobs.map((job) =>
          job.id === action.payload.jobId
            ? {
                ...job,
                downloadProgressPercent: action.payload.percent,
                bytesDownloaded: action.payload.bytesDownloaded,
                totalBytes: action.payload.totalBytes
              }
            : job
        )
      };

    case 'JOB_FAILURE':
      return {
        ...state,
        activeJobId: null,
        jobs: state.jobs.map((job) =>
          job.id === action.payload.jobId
            ? {
                ...job,
                status: 'failed',
                resolutionStatus: action.payload.resolutionStatus || 'provider_error',
                completedAt: Date.now(),
                error: {
                  code: action.payload.code,
                  message: action.payload.message,
                  ...(action.payload.retryAfterSeconds
                    ? { retryAfterSeconds: action.payload.retryAfterSeconds }
                    : {}),
                  ...(action.payload.rateLimitSource
                    ? { rateLimitSource: action.payload.rateLimitSource }
                    : {})
                }
              }
            : job
        )
      };

    case 'PAUSE_QUEUE':
      return {
        ...state,
        isPaused: true
      };

    case 'RESUME_QUEUE':
      if (state.upstreamCooldownRemaining && state.upstreamCooldownRemaining > 0) {
        return state;
      }
      return {
        ...state,
        isPaused: false
      };

    case 'TRIGGER_COOLDOWN': {
      const seconds = Math.max(1, action.payload.seconds);
      const until = Date.now() + seconds * 1000;
      return {
        ...state,
        isPaused: true,
        upstreamCooldownUntil: until,
        upstreamCooldownRemaining: seconds,
        upstreamRateLimitSource: action.payload.source || 'upstream'
      };
    }

    case 'TICK_COOLDOWN': {
      if (!state.upstreamCooldownUntil) {
        return state;
      }
      const remaining = Math.max(0, Math.ceil((state.upstreamCooldownUntil - Date.now()) / 1000));
      if (remaining <= 0) {
        return {
          ...state,
          isPaused: false,
          upstreamCooldownUntil: null,
          upstreamCooldownRemaining: null,
          upstreamRateLimitSource: null
        };
      }
      return {
        ...state,
        upstreamCooldownRemaining: remaining
      };
    }

    case 'CLEAR_COOLDOWN':
      return {
        ...state,
        isPaused: false,
        upstreamCooldownUntil: null,
        upstreamCooldownRemaining: null,
        upstreamRateLimitSource: null
      };

    case 'RETRY_JOB':
      if (state.upstreamCooldownRemaining && state.upstreamCooldownRemaining > 0) {
        return state;
      }
      return {
        ...state,
        jobs: state.jobs.map((job) =>
          job.id === action.payload.jobId && job.status === 'failed'
            ? {
                ...job,
                status: 'queued',
                error: undefined,
                isAutoRetrying: false,
                autoRetryCount: 0,
                nextRetryAt: undefined,
                retryCount: job.retryCount + 1
              }
            : job
        )
      };

    case 'SCHEDULE_AUTO_RETRY':
      return {
        ...state,
        jobs: state.jobs.map((job) =>
          job.id === action.payload.jobId
            ? {
                ...job,
                isAutoRetrying: true,
                autoRetryCount: action.payload.autoRetryCount,
                nextRetryAt: action.payload.nextRetryAt
              }
            : job
        )
      };

    case 'AUTO_RETRY_JOB':
      if (state.upstreamCooldownRemaining && state.upstreamCooldownRemaining > 0) {
        return state;
      }
      return {
        ...state,
        jobs: state.jobs.map((job) =>
          job.id === action.payload.jobId && job.status === 'failed'
            ? {
                ...job,
                status: 'queued',
                error: undefined,
                isAutoRetrying: false,
                nextRetryAt: undefined,
                retryCount: job.retryCount + 1
              }
            : job
        )
      };

    case 'CANCEL_AUTO_RETRY':
      return {
        ...state,
        jobs: state.jobs.map((job) =>
          job.id === action.payload.jobId
            ? {
                ...job,
                isAutoRetrying: false,
                nextRetryAt: undefined
              }
            : job
        )
      };

    case 'REMOVE_JOB':
      return {
        ...state,
        activeJobId: state.activeJobId === action.payload.jobId ? null : state.activeJobId,
        jobs: state.jobs.filter((job) => job.id !== action.payload.jobId)
      };

    case 'CLEAR_COMPLETED':
      return {
        ...state,
        jobs: state.jobs.filter((job) => job.status !== 'ready' && job.status !== 'preview_ready')
      };

    case 'CLEAR_FAILED':
      return {
        ...state,
        jobs: state.jobs.filter((job) => job.status !== 'failed')
      };

    case 'SET_ITEM_DOWNLOAD_STATUS':
      return {
        ...state,
        jobs: state.jobs.map((job) => {
          if (job.id !== action.payload.jobId) return job;
          const { itemId, status, error } = action.payload;
          const updatedMedia = job.media?.map((m) =>
            (m.id === itemId || m.filename === itemId)
              ? { ...m, status, error }
              : m
          );
          const updatedCarousel = job.carouselItems?.map((c) =>
            (c.id === itemId || c.filename === itemId)
              ? { ...c, status, error }
              : c
          );
          return {
            ...job,
            media: updatedMedia,
            carouselItems: updatedCarousel
          };
        })
      };

    case 'REFRESH_JOB_MEDIA':
      return {
        ...state,
        jobs: state.jobs.map((job) =>
          job.id === action.payload.jobId
            ? {
                ...job,
                media: action.payload.media,
                carouselItems: action.payload.carouselItems || job.carouselItems,
                status: job.status === 'failed' ? 'ready' : job.status,
                error: undefined
              }
            : job
        )
      };

    case 'SET_DOWNLOAD_ALL_STATS':
      return {
        ...state,
        downloadAllStats: action.payload
      };

    default:
      return state;
  }
}

function applyStandardFilenames(
  media: MediaItem[] | undefined,
  carouselItems: CarouselItem[] | undefined,
  author: string | undefined,
  shortcode: string,
  takenAt?: number | string
): { media: MediaItem[]; carouselItems?: CarouselItem[] } {
  const tracker = new FilenameCollisionTracker();

  const normalizedCarousel = carouselItems?.map((c, idx) => {
    const candidate = generateMediaFilename({
      username: author,
      shortcode,
      takenAt: c.takenAt || takenAt,
      slideNumber: c.carouselPosition?.index || (idx + 1),
      isCarousel: true,
      mediaType: c.type,
      originalFilename: c.filename
    });
    const filename = tracker.getUniqueFilename(candidate);
    return {
      ...c,
      filename,
      takenAt: c.takenAt || takenAt
    };
  });

  const normalizedMedia = (media || []).map((m, idx) => {
    const matchingCarousel = normalizedCarousel?.find((c) => c.id === m.id || c.index === idx);
    if (matchingCarousel) {
      return {
        ...m,
        filename: matchingCarousel.filename,
        takenAt: matchingCarousel.takenAt
      };
    }
    const isCar = (media && media.length > 1) || Boolean(m.carouselPosition);
    const candidate = generateMediaFilename({
      username: author,
      shortcode,
      takenAt: m.takenAt || takenAt,
      slideNumber: m.carouselPosition?.index || (isCar ? idx + 1 : undefined),
      isCarousel: isCar,
      mediaType: m.type,
      originalFilename: m.filename
    });
    const filename = tracker.getUniqueFilename(candidate);
    return {
      ...m,
      filename,
      takenAt: m.takenAt || takenAt,
      ...(m.resolutions ? { resolutions: m.resolutions } : {})
    };
  });

  return { media: normalizedMedia, carouselItems: normalizedCarousel };
}

export function isMediaUrlExpired(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    const oe = parsed.searchParams.get('oe');
    if (!oe) return false;
    const expiresAtSec = parseInt(oe, 16);
    if (isNaN(expiresAtSec)) return false;
    // Buffer by 60 seconds to prevent expiration mid-transfer
    return Date.now() >= (expiresAtSec - 60) * 1000;
  } catch {
    return false;
  }
}

export const QueueProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, dispatch] = useReducer(queueReducer, {
    jobs: [],
    isPaused: false,
    activeJobId: null,
    upstreamCooldownUntil: null,
    upstreamCooldownRemaining: null,
    upstreamRateLimitSource: null
  });

  // Sync scheduler cooldown with queue state
  useEffect(() => {
    if (state.upstreamCooldownRemaining && state.upstreamCooldownRemaining > 0) {
      schedulerRef.current?.triggerCooldown(state.upstreamCooldownRemaining);
    } else {
      schedulerRef.current?.clearCooldown();
    }
  }, [state.upstreamCooldownRemaining]);

  // Live Cooldown countdown timer
  useEffect(() => {
    if (!state.upstreamCooldownUntil) return;

    const interval = setInterval(() => {
      dispatch({ type: 'TICK_COOLDOWN' });
    }, 1000);

    return () => clearInterval(interval);
  }, [state.upstreamCooldownUntil]);

  const [downloadMode, setDownloadMode] = useState<DownloadMode>('individual');

  const [userAccessToken, setUserAccessTokenState] = useState<string>(() => {
    try {
      return localStorage.getItem('snapora_user_token') || '';
    } catch {
      return '';
    }
  });

  const setUserAccessToken = (token: string) => {
    setUserAccessTokenState(token);
    try {
      if (token) {
        localStorage.setItem('snapora_user_token', token);
      } else {
        localStorage.removeItem('snapora_user_token');
      }
    } catch {
      // Storage unavailable
    }
  };

  const schedulerRef = useRef<ClientRequestScheduler>(createRequestScheduler());
  const processingRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastRequestTimeRef = useRef<number>(0);
  const autoRetryTimersRef = useRef<Map<string, NodeJS.Timeout>>(new Map());
  const MAX_AUTO_RETRIES = 3;

  const scheduleAutoRetry = (job: QueueJob, isRateLimited?: boolean, retrySec?: number) => {
    const currentRetries = job.autoRetryCount || 0;
    if (currentRetries < MAX_AUTO_RETRIES) {
      const nextAttempt = currentRetries + 1;
      const delayMs = isRateLimited
        ? (retrySec || 60) * 1000
        : Math.min(1000 * Math.pow(2, currentRetries), 6000);

      const nextRetryAt = Date.now() + delayMs;

      // Clear any existing timer for this job
      const existing = autoRetryTimersRef.current.get(job.id);
      if (existing) {
        clearTimeout(existing);
      }

      dispatch({
        type: 'SCHEDULE_AUTO_RETRY',
        payload: {
          jobId: job.id,
          autoRetryCount: nextAttempt,
          nextRetryAt
        }
      });

      const timer = setTimeout(() => {
        autoRetryTimersRef.current.delete(job.id);
        dispatch({
          type: 'AUTO_RETRY_JOB',
          payload: { jobId: job.id }
        });
      }, delayMs);

      autoRetryTimersRef.current.set(job.id, timer);
    }
  };

  useEffect(() => {
    return () => {
      for (const timer of autoRetryTimersRef.current.values()) {
        clearTimeout(timer);
      }
      autoRetryTimersRef.current.clear();
    };
  }, []);

  const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');
  const isDemoMode = import.meta.env.VITE_DEMO_MODE === 'true';

  // Hydrate from IndexedDB on startup
  useEffect(() => {
    let mounted = true;
    loadJobsFromStorage().then((savedJobs) => {
      if (mounted && savedJobs.length > 0) {
        // Reset any leftover 'fetching' status to 'queued' to safely recover interrupted jobs
        const normalized = savedJobs.map((j) =>
          j.status === 'fetching' ? { ...j, status: 'queued' as const } : j
        );
        dispatch({ type: 'HYDRATE_STATE', payload: { jobs: normalized } });
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Persist jobs to IndexedDB whenever jobs list changes
  useEffect(() => {
    saveJobsToStorage(state.jobs);
  }, [state.jobs]);

  // Queue runner: strictly sequential processing (concurrency = 1)
  useEffect(() => {
    if (
      state.isPaused ||
      processingRef.current ||
      (state.upstreamCooldownRemaining !== null &&
        state.upstreamCooldownRemaining !== undefined &&
        state.upstreamCooldownRemaining > 0)
    ) {
      return;
    }

    const nextJob = state.jobs.find((job) => job.status === 'queued');
    if (!nextJob) {
      return;
    }

    processingRef.current = true;
    dispatch({ type: 'START_JOB', payload: { jobId: nextJob.id } });

    const controller = new AbortController();
    abortControllerRef.current = controller;

    (async () => {
      try {
        // Request scheduler: acquire token according to token-bucket and 28 req/60s rolling window
        await schedulerRef.current.acquireToken(controller.signal);

        if (controller.signal.aborted) {
          await schedulerRef.current.cancelPendingReservation();
          return;
        }
        if (isDemoMode) {
          // Client-side standalone demo resolution
          const mockResult = await resolveClientMock(nextJob.shortcode);
          if (mockResult.ok) {
            const { media, carouselItems } = applyStandardFilenames(
              mockResult.media,
              mockResult.carouselItems,
              mockResult.author,
              nextJob.shortcode
            );
            addRecentDownload({
              id: nextJob.id,
              url: nextJob.normalizedUrl,
              shortcode: nextJob.shortcode,
              author: mockResult.author,
              title: mockResult.title
            });
            dispatch({
              type: 'JOB_SUCCESS',
              payload: {
                jobId: nextJob.id,
                resolutionStatus: mockResult.status,
                provider: mockResult.provider,
                downloadAvailable: mockResult.downloadAvailable,
                disclaimer: mockResult.disclaimer,
                preview: mockResult.preview,
                media,
                carouselItems,
                title: mockResult.title,
                author: mockResult.author
              }
            });
          } else {
            dispatch({
              type: 'JOB_FAILURE',
              payload: {
                jobId: nextJob.id,
                code: mockResult.error?.code || 'FETCH_ERROR',
                message: mockResult.error?.message || 'Resolution failed in demo mode',
                resolutionStatus: mockResult.status || 'preview_unavailable'
              }
            });
            scheduleAutoRetry(nextJob, false);
          }
          return;
        }

        // Standard backend resolution via safe API client
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (userAccessToken) {
          headers['Authorization'] = `Bearer ${userAccessToken}`;
        }

        await schedulerRef.current.recordRequest();
        const apiResult = await safeFetchJson<{
          ok: boolean;
          status?: ResolutionStatus;
          provider?: string;
          downloadAvailable?: boolean;
          disclaimer?: string;
          preview?: PreviewData;
          media?: MediaItem[];
          carouselItems?: CarouselItem[];
          title?: string;
          author?: string;
          takenAt?: number | string;
          error?: {
            code: string;
            message: string;
          };
        }>(`${apiBaseUrl}/api/resolve`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            url: nextJob.normalizedUrl,
            userAccessToken: userAccessToken || undefined
          }),
          signal: controller.signal
        });

        if (!apiResult.ok) {
          const isRateLimited =
            apiResult.error.code === 'UPSTREAM_RATE_LIMITED' ||
            apiResult.error.code === 'RATE_LIMITED' ||
            apiResult.error.code === 'LOCAL_RATE_LIMITED' ||
            apiResult.status === 429;

          const retrySec = apiResult.error.retryAfterSeconds || 60;
          const source =
            apiResult.error.rateLimitSource ||
            (apiResult.error.code === 'LOCAL_RATE_LIMITED' ? 'snapora' : 'upstream');

          dispatch({
            type: 'JOB_FAILURE',
            payload: {
              jobId: nextJob.id,
              code: apiResult.error.code,
              message: apiResult.error.message,
              resolutionStatus: isRateLimited ? 'rate_limited' : 'provider_error',
              retryAfterSeconds: isRateLimited ? retrySec : undefined,
              rateLimitSource: isRateLimited ? source : undefined
            }
          });

          if (isRateLimited) {
            dispatch({
              type: 'TRIGGER_COOLDOWN',
              payload: {
                seconds: retrySec,
                source
              }
            });
          }
          scheduleAutoRetry(nextJob, isRateLimited, retrySec);
          return;
        }

        const data = apiResult.data;

        if (data.ok) {
          const { media, carouselItems } = applyStandardFilenames(
            data.media,
            data.carouselItems,
            data.author,
            nextJob.shortcode,
            data.takenAt
          );
          addRecentDownload({
            id: nextJob.id,
            url: nextJob.normalizedUrl,
            shortcode: nextJob.shortcode,
            author: data.author,
            title: data.title
          });
          dispatch({
            type: 'JOB_SUCCESS',
            payload: {
              jobId: nextJob.id,
              resolutionStatus: data.status,
              provider: data.provider,
              downloadAvailable: data.downloadAvailable,
              disclaimer: data.disclaimer,
              preview: data.preview,
              media,
              carouselItems,
              title: data.title,
              author: data.author,
              takenAt: data.takenAt
            }
          });
        } else {
          const isRateLimited =
            data.error?.code === 'UPSTREAM_RATE_LIMITED' ||
            data.error?.code === 'RATE_LIMITED' ||
            data.error?.code === 'LOCAL_RATE_LIMITED' ||
            data.status === 'rate_limited';

          const retrySec = (data.error as any)?.retryAfterSeconds || 60;
          const source = data.error?.code === 'LOCAL_RATE_LIMITED' ? 'snapora' : 'upstream';

          dispatch({
            type: 'JOB_FAILURE',
            payload: {
              jobId: nextJob.id,
              code: data.error?.code || 'FETCH_ERROR',
              message: data.error?.message || 'Failed to resolve media from upstream endpoint',
              resolutionStatus: data.status || (isRateLimited ? 'rate_limited' : 'provider_error'),
              retryAfterSeconds: isRateLimited ? retrySec : undefined,
              rateLimitSource: isRateLimited ? source : undefined
            }
          });

          if (isRateLimited) {
            dispatch({
              type: 'TRIGGER_COOLDOWN',
              payload: {
                seconds: retrySec,
                source
              }
            });
          }
          scheduleAutoRetry(nextJob, isRateLimited, retrySec);
        }
      } catch (err: unknown) {
        if ((err instanceof DOMException && err.name === 'AbortError') || (err as { name?: string })?.name === 'AbortError') {
          // Job was cancelled by user
          return;
        }

        const errorMessage = err instanceof Error ? err.message : 'Connection interrupted. Please check your connection and retry.';
        dispatch({
          type: 'JOB_FAILURE',
          payload: {
            jobId: nextJob.id,
            code: 'NETWORK_ERROR',
            message: errorMessage,
            resolutionStatus: 'provider_error'
          }
        });
        scheduleAutoRetry(nextJob, false);
      } finally {
        lastRequestTimeRef.current = Date.now();
        processingRef.current = false;
        abortControllerRef.current = null;
      }
    })();
  }, [
    state.jobs,
    state.isPaused,
    state.activeJobId,
    state.upstreamCooldownRemaining,
    apiBaseUrl,
    isDemoMode,
    userAccessToken
  ]);

  const addUrls = (rawText: string) => {
    const { valid, invalid } = parseBatchUrls(rawText);

    // Check duplicates against currently active jobs in queue
    const currentShortcodes = new Set(state.jobs.map((j) => j.shortcode));
    const nonDuplicates = valid.filter((v) => !currentShortcodes.has(v.shortcode));
    const duplicateCount = valid.length - nonDuplicates.length;

    const now = Date.now();
    const addedJobIds: string[] = [];
    const jobsWithIds = nonDuplicates.map((item, index) => {
      const id = `job_${now}_${index}_${Math.random().toString(36).slice(2, 7)}`;
      addedJobIds.push(id);
      return { ...item, id };
    });

    if (jobsWithIds.length > 0) {
      dispatch({ type: 'ADD_JOBS', payload: jobsWithIds });
    }

    return {
      addedCount: nonDuplicates.length,
      duplicateCount,
      invalidCount: invalid.length,
      addedJobIds
    };
  };

  const pauseQueue = () => dispatch({ type: 'PAUSE_QUEUE' });
  const resumeQueue = () => dispatch({ type: 'RESUME_QUEUE' });

  const retryJob = (jobId: string) => {
    const timer = autoRetryTimersRef.current.get(jobId);
    if (timer) {
      clearTimeout(timer);
      autoRetryTimersRef.current.delete(jobId);
    }
    const job = state.jobs.find((j) => j.id === jobId);
    if (job && job.status === 'failed') {
      dispatch({ type: 'RETRY_JOB', payload: { jobId } });
    }
  };

  const removeJob = (jobId: string) => {
    const timer = autoRetryTimersRef.current.get(jobId);
    if (timer) {
      clearTimeout(timer);
      autoRetryTimersRef.current.delete(jobId);
    }
    if (state.activeJobId === jobId && abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    dispatch({ type: 'REMOVE_JOB', payload: { jobId } });
  };

  const clearCompleted = () => dispatch({ type: 'CLEAR_COMPLETED' });
  const clearFailed = () => {
    state.jobs
      .filter((j) => j.status === 'failed')
      .forEach((j) => {
        const timer = autoRetryTimersRef.current.get(j.id);
        if (timer) {
          clearTimeout(timer);
          autoRetryTimersRef.current.delete(j.id);
        }
      });
    dispatch({ type: 'CLEAR_FAILED' });
  };

  const triggerDownload = (media: MediaItem) => {
    const link = document.createElement('a');
    if (!isDemoMode && apiBaseUrl && (media.url.startsWith('https://scontent') || media.url.includes('cdninstagram') || media.url.includes('fbcdn.net'))) {
      link.href = `${apiBaseUrl}/api/download?url=${encodeURIComponent(media.url)}&filename=${encodeURIComponent(media.filename)}`;
    } else {
      link.href = media.url;
    }
    link.download = media.filename;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const downloadAbortControllerRef = useRef<AbortController | null>(null);

  const refreshJobMedia = async (jobId: string): Promise<QueueJob | null> => {
    const job = state.jobs.find((j) => j.id === jobId);
    if (!job || isDemoMode) return job || null;

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (userAccessToken) {
        headers['Authorization'] = `Bearer ${userAccessToken}`;
      }

      const apiResult = await safeFetchJson<{
        ok: boolean;
        media?: MediaItem[];
        carouselItems?: CarouselItem[];
        author?: string;
        takenAt?: number | string;
      }>(`${apiBaseUrl}/api/resolve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          url: job.normalizedUrl,
          userAccessToken: userAccessToken || undefined
        })
      });

      if (apiResult.ok && apiResult.data.ok && apiResult.data.media) {
        const { media, carouselItems } = applyStandardFilenames(
          apiResult.data.media,
          apiResult.data.carouselItems,
          apiResult.data.author || job.author,
          job.shortcode,
          apiResult.data.takenAt || job.takenAt
        );

        dispatch({
          type: 'REFRESH_JOB_MEDIA',
          payload: {
            jobId: job.id,
            media,
            carouselItems
          }
        });

        return {
          ...job,
          media,
          carouselItems
        };
      }
    } catch {
      // Return unrefreshed job on network failure
    }
    return job;
  };

  const downloadMediaItem = async (jobId: string, item: MediaItem | CarouselItem): Promise<boolean> => {
    const itemId = item.id || item.filename;

    if (item.downloadable === false || !item.url) {
      dispatch({
        type: 'SET_ITEM_DOWNLOAD_STATUS',
        payload: {
          jobId,
          itemId,
          status: 'failed',
          error: 'Original media download is unavailable for this item (preview only).'
        }
      });
      return false;
    }

    dispatch({
      type: 'SET_ITEM_DOWNLOAD_STATUS',
      payload: {
        jobId,
        itemId,
        status: 'downloading',
        progress: 10
      }
    });

    try {
      let currentItem = item;

      // 1. Proactive URL expiration check: If signed URL has expired, refresh metadata before fetching
      if (!isDemoMode && isMediaUrlExpired(currentItem.url)) {
        const refreshed = await refreshJobMedia(jobId);
        if (refreshed) {
          const freshItem =
            refreshed.media?.find((m) => m.id === itemId || m.filename === itemId) ||
            refreshed.carouselItems?.find((c) => c.id === itemId || c.filename === itemId);
          if (freshItem && freshItem.url) {
            currentItem = freshItem;
          }
        }
      }

      let blob: Blob;

      if (!isDemoMode && (currentItem.url.startsWith('https://scontent') || currentItem.url.includes('cdninstagram') || currentItem.url.includes('fbcdn.net') || currentItem.url.includes('instagram.com') || currentItem.url.includes('redgifs.com'))) {
        let downloadUrl = `${apiBaseUrl}/api/download?url=${encodeURIComponent(currentItem.url)}&filename=${encodeURIComponent(currentItem.filename)}&expectedType=${encodeURIComponent(currentItem.type)}`;
        let response = await fetch(downloadUrl);

        // 2. Reactive expiration check: If upstream returned 403 / 410, refresh metadata and retry once
        if (!response.ok && (response.status === 403 || response.status === 410)) {
          const refreshed = await refreshJobMedia(jobId);
          if (refreshed) {
            const freshItem =
              refreshed.media?.find((m) => m.id === itemId || m.filename === itemId) ||
              refreshed.carouselItems?.find((c) => c.id === itemId || c.filename === itemId);
            if (freshItem && freshItem.url && freshItem.url !== currentItem.url) {
              currentItem = freshItem;
              downloadUrl = `${apiBaseUrl}/api/download?url=${encodeURIComponent(currentItem.url)}&filename=${encodeURIComponent(currentItem.filename)}&expectedType=${encodeURIComponent(currentItem.type)}`;
              response = await fetch(downloadUrl);
            }
          }
        }

        // 3. Handle rate limits with backoff
        if (response.status === 429) {
          const retryAfter = parseInt(response.headers.get('retry-after') || '0', 10);
          if (retryAfter > 0) {
            await new Promise((r) => setTimeout(r, Math.min(retryAfter, 60) * 1000));
          }
        }

        // Automatic retry for transient 5xx or rate limits during download stream (up to 3 total attempts)
        let downloadRetries = 0;
        while (!response.ok && (response.status >= 500 || response.status === 429) && downloadRetries < 2) {
          downloadRetries++;
          const retryAfter = parseInt(response.headers.get('retry-after') || '1', 10);
          const waitMs = response.status === 429
            ? Math.min(retryAfter, 10) * 1000
            : 500 * Math.pow(2, downloadRetries);
          await new Promise((r) => setTimeout(r, waitMs));
          response = await fetch(downloadUrl);
        }

        if (!response.ok) {
          let errMsg = `Download failed with HTTP ${response.status}`;
          try {
            const raw = await response.text();
            if (raw.trim()) {
              const parsed = JSON.parse(raw);
              errMsg = parsed.error?.message || errMsg;
            }
          } catch {
            // fallback
          }
          dispatch({
            type: 'SET_ITEM_DOWNLOAD_STATUS',
            payload: {
              jobId,
              itemId,
              status: 'failed',
              error: errMsg
            }
          });
          return false;
        }
        blob = await response.blob();
      } else {
        // Direct or demo mode download
        const response = await fetch(currentItem.url);
        if (!response.ok) {
          throw new Error(`Direct fetch failed (HTTP ${response.status})`);
        }
        blob = await response.blob();
      }

      // Download actual validated media bytes via managed object URL lifecycle
      triggerManagedBlobDownload(blob, currentItem.filename);

      dispatch({
        type: 'SET_ITEM_DOWNLOAD_STATUS',
        payload: {
          jobId,
          itemId,
          status: 'completed',
          progress: 100
        }
      });
      return true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Download failed';
      dispatch({
        type: 'SET_ITEM_DOWNLOAD_STATUS',
        payload: {
          jobId,
          itemId,
          status: 'failed',
          error: msg
        }
      });
      return false;
    }
  };

  const downloadAll = async (
    targetJobId?: string,
    options?: DownloadAllOptions
  ) => {
    // Prevent duplicate concurrent execution
    if (downloadAbortControllerRef.current) {
      return;
    }

    const retryFailedOnly = Boolean(options?.retryFailedOnly);
    const activeMode = options?.mode || downloadMode;
    const targetJobIds = options?.targetJobIds;

    const jobsToProcess = targetJobIds && targetJobIds.length > 0
      ? state.jobs.filter((j) => targetJobIds.includes(j.id))
      : targetJobId
      ? state.jobs.filter((j) => j.id === targetJobId)
      : state.jobs;

    const itemsToDownload: Array<{ jobId: string; item: MediaItem | CarouselItem }> = [];

    jobsToProcess.forEach((job) => {
      const candidates = job.carouselItems && job.carouselItems.length > 0
        ? job.carouselItems
        : job.media || [];

      candidates.forEach((item) => {
        if (item.downloadable === false || !item.url) return;
        if (retryFailedOnly) {
          if (item.status === 'failed') {
            itemsToDownload.push({ jobId: job.id, item });
          }
        } else {
          itemsToDownload.push({ jobId: job.id, item });
        }
      });
    });

    if (itemsToDownload.length === 0) {
      return;
    }

    // If downloading without retryFailedOnly, check if some items already completed
    if (!retryFailedOnly) {
      const hasUncompleted = itemsToDownload.some(({ item }) => item.status !== 'completed');
      if (hasUncompleted) {
        const pendingItems = itemsToDownload.filter(({ item }) => item.status !== 'completed');
        itemsToDownload.length = 0;
        itemsToDownload.push(...pendingItems);
      }
    }

    // Ensure all items in the download scope have unique, collision-free filenames
    const batchTracker = new FilenameCollisionTracker();
    itemsToDownload.forEach(({ item }) => {
      item.filename = batchTracker.getUniqueFilename(item.filename);
    });

    const abortController = new AbortController();
    downloadAbortControllerRef.current = abortController;

    // --- ZIP MODE BRANCH ---
    if (activeMode === 'zip') {
      if (itemsToDownload.length > MAX_ZIP_ITEMS) {
        dispatch({
          type: 'SET_DOWNLOAD_ALL_STATS',
          payload: {
            active: false,
            mode: 'zip',
            phase: 'completed',
            total: itemsToDownload.length,
            completed: 0,
            failed: itemsToDownload.length,
            error: `Queue contains ${itemsToDownload.length} items, which exceeds the maximum archive limit of ${MAX_ZIP_ITEMS} files. Please select individual posts or use 'Download individually'.`
          }
        });
        return;
      }

      const targetJob = targetJobId ? state.jobs.find((j) => j.id === targetJobId) : undefined;
      const archivePrefix = targetJob
        ? `Snapora_${targetJob.author || 'post'}_${targetJob.shortcode}`
        : undefined;

      try {
        const zipResult = await buildAndDownloadZip({
          items: itemsToDownload,
          apiBaseUrl,
          isDemoMode,
          archivePrefix,
          signal: abortController.signal,
          onProgress: (update) => {
            dispatch({
              type: 'SET_DOWNLOAD_ALL_STATS',
              payload: {
                active: update.phase === 'fetching' || update.phase === 'compressing',
                mode: 'zip',
                phase: update.phase,
                total: update.total,
                completed: update.completed,
                failed: update.failed,
                currentFilename: update.currentFilename,
                archiveName: update.archiveName
              }
            });
          },
          onItemStatus: (jobId, itemId, status, error) => {
            dispatch({
              type: 'SET_ITEM_DOWNLOAD_STATUS',
              payload: {
                jobId,
                itemId,
                status,
                error
              }
            });
          }
        });

        if (!zipResult.success) {
          dispatch({
            type: 'SET_DOWNLOAD_ALL_STATS',
            payload: {
              active: false,
              mode: 'zip',
              phase: 'completed',
              total: itemsToDownload.length,
              completed: zipResult.completed,
              failed: zipResult.failed,
              error: zipResult.error || 'Failed to generate ZIP archive'
            }
          });
        }
      } finally {
        downloadAbortControllerRef.current = null;
      }
      return;
    }

    // --- INDIVIDUAL DOWNLOAD MODE BRANCH ---
    let completed = 0;
    let failed = 0;

    dispatch({
      type: 'SET_DOWNLOAD_ALL_STATS',
      payload: {
        active: true,
        mode: 'individual',
        phase: 'fetching',
        total: itemsToDownload.length,
        completed: 0,
        failed: 0,
        currentFilename: itemsToDownload[0].item.filename
      }
    });

    for (let i = 0; i < itemsToDownload.length; i++) {
      if (abortController.signal.aborted) {
        break;
      }

      const { jobId, item } = itemsToDownload[i];
      dispatch({
        type: 'SET_DOWNLOAD_ALL_STATS',
        payload: {
          active: true,
          mode: 'individual',
          phase: 'fetching',
          total: itemsToDownload.length,
          completed,
          failed,
          currentFilename: item.filename
        }
      });

      const success = await downloadMediaItem(jobId, item);
      if (success) {
        completed++;
      } else {
        failed++;
      }

      if (i < itemsToDownload.length - 1 && !abortController.signal.aborted) {
        await new Promise((r) => setTimeout(r, 400));
      }
    }

    dispatch({
      type: 'SET_DOWNLOAD_ALL_STATS',
      payload: {
        active: false,
        mode: 'individual',
        phase: abortController.signal.aborted ? 'cancelled' : 'completed',
        total: itemsToDownload.length,
        completed,
        failed
      }
    });
    downloadAbortControllerRef.current = null;
  };

  const downloadItemsAsZip = async (
    customItems: Array<{ jobId: string; item: MediaItem | CarouselItem }>,
    archivePrefix?: string
  ): Promise<ZipResult> => {
    if (downloadAbortControllerRef.current || customItems.length === 0) {
      return {
        success: false,
        archiveName: '',
        completed: 0,
        failed: 0,
        failedItemIds: [],
        totalBytes: 0,
        error: customItems.length === 0 ? 'No items selected' : 'Another download operation is currently in progress'
      };
    }

    const abortController = new AbortController();
    downloadAbortControllerRef.current = abortController;

    const batchTracker = new FilenameCollisionTracker();
    customItems.forEach(({ item }) => {
      item.filename = batchTracker.getUniqueFilename(item.filename);
    });

    try {
      const result = await buildAndDownloadZip({
        items: customItems,
        apiBaseUrl,
        isDemoMode,
        archivePrefix,
        signal: abortController.signal,
        onProgress: (update) => {
          dispatch({
            type: 'SET_DOWNLOAD_ALL_STATS',
            payload: {
              active: update.phase === 'fetching' || update.phase === 'compressing',
              mode: 'zip',
              phase: update.phase,
              total: update.total,
              completed: update.completed,
              failed: update.failed,
              currentFilename: update.currentFilename,
              archiveName: update.archiveName
            }
          });
        }
      });
      return result;
    } finally {
      downloadAbortControllerRef.current = null;
    }
  };

  const cancelDownloadAll = () => {
    if (downloadAbortControllerRef.current) {
      downloadAbortControllerRef.current.abort();
      downloadAbortControllerRef.current = null;
    }
    if (state.downloadAllStats?.active) {
      dispatch({
        type: 'SET_DOWNLOAD_ALL_STATS',
        payload: {
          ...state.downloadAllStats,
          active: false,
          phase: 'cancelled'
        }
      });
    }
  };

  return (
    <QueueContext.Provider
      value={{
        state,
        userAccessToken,
        setUserAccessToken,
        downloadMode,
        setDownloadMode,
        addUrls,
        pauseQueue,
        resumeQueue,
        retryJob,
        removeJob,
        clearCompleted,
        clearFailed,
        triggerDownload,
        downloadMediaItem,
        downloadAll,
        downloadItemsAsZip,
        cancelDownloadAll,
        isCrossTabSupported: schedulerRef.current?.isCrossTabSupported() ?? false
      }}
    >
      {children}
    </QueueContext.Provider>
  );
};

export function useQueue(): QueueContextType {
  const context = useContext(QueueContext);
  if (!context) {
    throw new Error('useQueue must be used within a QueueProvider');
  }
  return context;
}
