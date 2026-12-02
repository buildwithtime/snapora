import { TikTokResolvedData, TikTokWorkspaceRecord } from '../types.js';
import { isMetadataExpired } from '../../../utils/retention.js';

const STORAGE_KEY = 'snapora_tiktok_workspace_history';
const MAX_HISTORY_RECORDS = 50;

export function loadTikTokRecords(): TikTokWorkspaceRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    let modified = false;
    const records: TikTokWorkspaceRecord[] = parsed.slice(0, MAX_HISTORY_RECORDS).map((record) => {
      const expiresAt = record.data?.metadataExpiresAt;
      const isExpired = expiresAt ? isMetadataExpired(expiresAt) : false;

      if (isExpired && !record.data?.isExpired) {
        modified = true;
        return {
          ...record,
          data: {
            ...record.data,
            title: '[Metadata Expired - Please Refresh]',
            author: undefined,
            thumbnails: [],
            isExpired: true
          }
        };
      }

      return {
        ...record,
        data: {
          ...record.data,
          isExpired
        }
      };
    });

    if (modified) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    }

    return records;
  } catch {
    return [];
  }
}

export function saveTikTokRecord(
  data: TikTokResolvedData,
  notes?: string,
  tags?: string[],
  collections?: string[]
): TikTokWorkspaceRecord {
  try {
    const records = loadTikTokRecords();
    const existingIndex = records.findIndex(
      (r) => r.videoId === data.videoId || r.canonicalUrl === data.canonicalUrl
    );

    const now = Date.now();
    let record: TikTokWorkspaceRecord;

    if (existingIndex >= 0) {
      const existing = records[existingIndex];
      record = {
        ...existing,
        data,
        notes: notes !== undefined ? notes : existing.notes,
        tags: tags !== undefined ? tags : existing.tags,
        collections: collections !== undefined ? collections : existing.collections,
        updatedAt: now
      };
      records.splice(existingIndex, 1);
      records.unshift(record);
    } else {
      record = {
        id: `tt_${data.videoId}_${now}`,
        url: data.canonicalUrl,
        canonicalUrl: data.canonicalUrl,
        videoId: data.videoId,
        data,
        notes,
        tags,
        collections,
        createdAt: now,
        updatedAt: now
      };
      records.unshift(record);
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify(records.slice(0, MAX_HISTORY_RECORDS)));
    return record;
  } catch {
    return {
      id: `tt_${data.videoId}_${Date.now()}`,
      url: data.canonicalUrl,
      canonicalUrl: data.canonicalUrl,
      videoId: data.videoId,
      data,
      notes,
      tags,
      collections,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
  }
}

export function updateTikTokRecordUserFields(
  id: string,
  fields: { notes?: string; tags?: string[]; collections?: string[] }
): TikTokWorkspaceRecord | null {
  try {
    const records = loadTikTokRecords();
    const idx = records.findIndex((r) => r.id === id);
    if (idx === -1) return null;

    records[idx] = {
      ...records[idx],
      notes: fields.notes !== undefined ? fields.notes : records[idx].notes,
      tags: fields.tags !== undefined ? fields.tags : records[idx].tags,
      collections: fields.collections !== undefined ? fields.collections : records[idx].collections,
      updatedAt: Date.now()
    };

    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    return records[idx];
  } catch {
    return null;
  }
}

export function refreshTikTokRecord(id: string, freshData: TikTokResolvedData): TikTokWorkspaceRecord | null {
  try {
    const records = loadTikTokRecords();
    const idx = records.findIndex((r) => r.id === id);
    if (idx === -1) return null;

    records[idx] = {
      ...records[idx],
      url: freshData.canonicalUrl,
      canonicalUrl: freshData.canonicalUrl,
      videoId: freshData.videoId,
      data: {
        ...freshData,
        isExpired: false
      },
      updatedAt: Date.now()
    };

    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    return records[idx];
  } catch {
    return null;
  }
}

export function deleteTikTokRecord(id: string): void {
  try {
    const records = loadTikTokRecords().filter((r) => r.id !== id);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  } catch {
    // ignore
  }
}

export function clearAllTikTokRecords(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
