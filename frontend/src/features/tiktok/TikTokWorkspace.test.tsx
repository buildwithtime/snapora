import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TikTokWorkspace } from './TikTokWorkspace.js';
import * as tiktokApi from './services/tiktokApi.js';

describe('TikTokWorkspace Integration Suite', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const mockTikTokData = {
    videoId: '6718335390845095173',
    canonicalUrl: 'https://www.tiktok.com/@scout2015/video/6718335390845095173',
    title: 'Scramble the Eggs morning clip',
    author: 'scout2015',
    authorUrl: 'https://www.tiktok.com/@scout2015',
    embedUrl: 'https://www.tiktok.com/player/v1/6718335390845095173',
    embedStatus: 'unknown' as const,
    metadataCapability: 'BASIC_METADATA' as const,
    metadataFetchedAt: new Date().toISOString(),
    metadataExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    thumbnails: [
      {
        resolution: 'cover',
        url: 'https://p16-sign-sg.tiktokcdn.com/obj/sample-cover.jpg',
        width: 720,
        height: 1280,
        verified: true
      }
    ],
    isExpired: false
  };

  it('renders TikTok workspace header, input, and empty history', () => {
    render(<TikTokWorkspace />);

    expect(screen.getByTestId('tiktok-workspace')).toBeDefined();
    expect(screen.getByText('TikTok Public Video Workspace')).toBeDefined();
    expect(screen.getByText('No Watermark Stripping')).toBeDefined();
    expect(screen.getByPlaceholderText(/Paste TikTok URL/i)).toBeDefined();
    expect(screen.getByTestId('tiktok-history-empty')).toBeDefined();
  });

  it('rejects non-video TikTok profile URLs cleanly and accepts canonical video URLs', async () => {
    render(<TikTokWorkspace />);

    const input = screen.getByPlaceholderText(/Paste TikTok URL/i);
    fireEvent.change(input, { target: { value: 'https://www.tiktok.com/@scout2015' } });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeDefined();
    });

    fireEvent.change(input, {
      target: { value: 'https://www.tiktok.com/@scout2015/video/6718335390845095173' }
    });
    await waitFor(() => {
      expect(screen.getByText(/Canonical TikTok Video/i)).toBeDefined();
    });
  });

  it('resolves a TikTok video, displays cover download, sandboxed official player toggle, metadata, and history', async () => {
    vi.spyOn(tiktokApi, 'resolveTikTokVideo').mockResolvedValueOnce({
      ok: true,
      data: mockTikTokData
    });

    render(<TikTokWorkspace />);

    const input = screen.getByPlaceholderText(/Paste TikTok URL/i);
    fireEvent.change(input, {
      target: { value: 'https://www.tiktok.com/@scout2015/video/6718335390845095173' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Resolve TikTok/i }));

    await waitFor(() => {
      expect(screen.getByTestId('tiktok-embed-preview')).toBeDefined();
    });

    const downloadLink = screen.getByTestId('download-tiktok-thumb') as HTMLAnchorElement;
    expect(downloadLink.getAttribute('href')).toContain('/api/download?');
    expect(downloadLink.getAttribute('href')).toContain('tiktokcdn.com');

    // Toggle official sandboxed player embed
    fireEvent.click(screen.getByTestId('toggle-tiktok-embed'));
    const iframe = document.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-popups allow-presentation');
    expect(iframe?.getAttribute('src')).toBe('https://www.tiktok.com/player/v1/6718335390845095173');

    expect(screen.getByTestId('tiktok-metadata-card')).toBeDefined();
    expect(screen.getByTestId('tiktok-history-item-6718335390845095173')).toBeDefined();
  });

  it('supports Multi-Link Batch resolution for TikTok URLs and shortlinks', async () => {
    const spy = vi.spyOn(tiktokApi, 'resolveTikTokVideo')
      .mockResolvedValueOnce({ ok: true, data: mockTikTokData })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          ...mockTikTokData,
          videoId: '7341234567890123456',
          canonicalUrl: 'https://www.tiktok.com/@creator2/video/7341234567890123456',
          title: 'Second TikTok Video'
        }
      });

    render(<TikTokWorkspace />);

    fireEvent.click(screen.getByTestId('tt-mode-batch'));
    const textarea = screen.getByTestId('tt-batch-textarea');
    fireEvent.change(textarea, {
      target: {
        value: 'https://www.tiktok.com/@scout2015/video/6718335390845095173\nhttps://vm.tiktok.com/ZM8abcdef/'
      }
    });

    await waitFor(() => {
      expect(screen.getByText(/2 valid TikTok links/i)).toBeDefined();
    });

    fireEvent.click(screen.getByTestId('tt-batch-submit'));

    await waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('tiktok-history-item-6718335390845095173')).toBeDefined();
      expect(screen.getByTestId('tiktok-history-item-7341234567890123456')).toBeDefined();
    });
  });
});
