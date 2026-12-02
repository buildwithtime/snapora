import { PinterestResolvedData, PinterestWorkspaceRecord } from '../types.js';
import { isMetadataExpired } from '../../../utils/retention.js';

const STORAGE_KEY = 'snapora_pinterest_workspace_history';
const MAX_HISTORY_RECORDS = 50;

export function loadPinterestRecords(): PinterestWorkspaceRecord[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    let modified = false;
    const records: PinterestWorkspaceRecord[] = parsed.slice(0, MAX_HISTORY_RECORDS).map((record) => {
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
            description: undefined,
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
  } catch (err) {
    console.warn('Failed to load Pinterest workspace records:', err);
    return [];
  }
}

export function savePinterestRecord(
  data: PinterestResolvedData,
  notes?: string,
  tags?: string[],
  collections?: string[]
): PinterestWorkspaceRecord {
  try {
    const records = loadPinterestRecords();
    const existingIndex = records.findIndex(
      (r) => r.pinId === data.pinId || r.canonicalUrl === data.canonicalUrl
    );

    const now = Date.now();
    let record: PinterestWorkspaceRecord;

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
        id: `pin_${data.pinId}_${now}`,
        url: data.canonicalUrl,
        canonicalUrl: data.canonicalUrl,
        pinId: data.pinId,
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
  } catch (err) {
    console.warn('Failed to save Pinterest record:', err);
    return {
      id: `pin_${data.pinId}_${Date.now()}`,
      url: data.canonicalUrl,
      canonicalUrl: data.canonicalUrl,
      pinId: data.pinId,
      data,
      notes,
      tags,
      collections,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
  }
}

export function updatePinterestRecordUserFields(
  id: string,
  fields: { notes?: string; tags?: string[]; collections?: string[] }
): PinterestWorkspaceRecord | null {
  try {
    const records = loadPinterestRecords();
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

export function refreshPinterestRecord(id: string, freshData: PinterestResolvedData): PinterestWorkspaceRecord | null {
  try {
    const records = loadPinterestRecords();
    const idx = records.findIndex((r) => r.id === id);
    if (idx === -1) return null;

    records[idx] = {
      ...records[idx],
      url: freshData.canonicalUrl,
      canonicalUrl: freshData.canonicalUrl,
      pinId: freshData.pinId,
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

export function deletePinterestRecord(id: string): void {
  try {
    const records = loadPinterestRecords().filter((r) => r.id !== id);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  } catch {
    // ignore
  }
}

export function clearAllPinterestRecords(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
