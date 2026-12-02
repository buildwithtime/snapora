import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import App from '../App.js';
import * as youtubeApi from '../features/youtube/services/youtubeApi.js';
import * as tiktokApi from '../features/tiktok/services/tiktokApi.js';

vi.mock('../utils/storage.js', () => ({
  saveJobsToStorage: vi.fn(),
  loadJobsFromStorage: vi.fn().mockResolvedValue([]),
  clearAllJobsFromStorage: vi.fn().mockResolvedValue(undefined)
}));

describe('Competitive Edge UI & Multi-Platform Workflow Upgrades', () => {
  const originalHash = window.location.hash;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('VITE_DEMO_MODE', 'true');
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    window.location.hash = '';
  });

  afterEach(() => {
    window.location.hash = originalHash;
  });

  it('toggles between dark and light themes and persists choice in localStorage', () => {
    render(<App />);

    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    const toggleBtn = screen.getByTestId('theme-toggle');
    fireEvent.click(toggleBtn);

    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem('snapora_theme')).toBe('light');

    fireEvent.click(toggleBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem('snapora_theme')).toBe('dark');
  });

  it('opens Supported Services panel and navigates to Pinterest workspace via #pinterest', () => {
    render(<App />);

    const servicesBtn = screen.getByTestId('supported-services-btn');
    fireEvent.click(servicesBtn);

    expect(screen.getByTestId('supported-services-panel')).toBeDefined();

    // Switch directly to Pinterest tab
    fireEvent.click(screen.getByTestId('tab-pinterest'));
    expect(window.location.hash).toBe('#pinterest');
    expect(screen.getByTestId('pinterest-workspace')).toBeDefined();
    expect(screen.queryByPlaceholderText(/Paste your Instagram link/i)).toBeNull();
  });

  it('hands off detected YouTube and Pinterest URLs smoothly into the target workspace input', () => {
    render(<App />);

    const igInput = screen.getByPlaceholderText(/Paste your Instagram link/i);

    // Paste a YouTube link in Instagram tab
    fireEvent.change(igInput, { target: { value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } });
    const switchYtBtn = screen.getByRole('button', { name: /Switch to YouTube Workspace/i });
    fireEvent.click(switchYtBtn);

    const ytInput = screen.getByPlaceholderText(/Paste YouTube URL/i) as HTMLInputElement;
    expect(ytInput.value).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');

    // Switch back to Instagram and test Pinterest handoff
    fireEvent.click(screen.getByTestId('tab-instagram'));
    const igInputAgain = screen.getByPlaceholderText(/Paste your Instagram link/i);
    fireEvent.change(igInputAgain, { target: { value: 'https://www.pinterest.com/pin/123456789012345678/' } });

    const switchPinBtn = screen.getByRole('button', { name: /Switch to Pinterest Workspace/i });
    fireEvent.click(switchPinBtn);

    const pinInput = screen.getByPlaceholderText(/Paste Pinterest Pin URL/i) as HTMLInputElement;
    expect(pinInput.value).toBe('https://www.pinterest.com/pin/123456789012345678/');
  });

  it('supports Multi-Link Batch resolution inside YouTube Workspace', async () => {
    window.location.hash = '#youtube';
    const spy = vi.spyOn(youtubeApi, 'resolveYouTubeVideo')
      .mockResolvedValueOnce({
        ok: true,
        data: {
          videoId: 'dQw4w9WgXcQ',
          canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          title: 'First Batch Video',
          author: 'Creator One',
          embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
          embedStatus: 'allowed',
          metadataCapability: 'FULL_METADATA',
          metadataFetchedAt: new Date().toISOString(),
          metadataExpiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
          thumbnails: [
            {
              resolution: 'maxresdefault',
              url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
              width: 1280,
              height: 720,
              verified: true
            }
          ]
        }
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          videoId: 'abcdef12345',
          canonicalUrl: 'https://www.youtube.com/watch?v=abcdef12345',
          title: 'Second Batch Video',
          author: 'Creator Two',
          embedUrl: 'https://www.youtube-nocookie.com/embed/abcdef12345',
          embedStatus: 'allowed',
          metadataCapability: 'FULL_METADATA',
          metadataFetchedAt: new Date().toISOString(),
          metadataExpiresAt: new Date(Date.now() + 30 * 86400000).toISOString(),
          thumbnails: [
            {
              resolution: 'hqdefault',
              url: 'https://i.ytimg.com/vi/abcdef12345/hqdefault.jpg',
              width: 480,
              height: 360,
              verified: false
            }
          ]
        }
      });

    render(<App />);

    fireEvent.click(screen.getByTestId('yt-mode-batch'));
    const batchArea = screen.getByTestId('yt-batch-textarea');
    fireEvent.change(batchArea, {
      target: {
        value: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ\nhttps://youtu.be/abcdef12345\nhttps://www.youtube.com/playlist?list=PL123'
      }
    });

    await waitFor(() => {
      expect(screen.getByText(/2 valid video links/i)).toBeDefined();
      expect(screen.getByText(/1 unsupported skipped/i)).toBeDefined();
    });

    fireEvent.click(screen.getByTestId('yt-batch-submit'));

    await waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('youtube-batch-notice')).toBeDefined();
      expect(screen.getByTestId('history-item-dQw4w9WgXcQ')).toBeDefined();
      expect(screen.getByTestId('history-item-abcdef12345')).toBeDefined();
    });
  });

  it('filters multi-item Instagram queue by search query and status', async () => {
    render(<App />);

    const igInput = screen.getByPlaceholderText(/Paste your Instagram link/i);
    fireEvent.change(igInput, {
      target: {
        value: 'https://www.instagram.com/p/ALPHA111/\nhttps://www.instagram.com/p/BETA222/'
      }
    });
    fireEvent.click(screen.getByText('Fetch Media'));

    await waitFor(() => {
      expect(screen.getByTestId('queue-filter-bar')).toBeDefined();
    });

    const searchInput = screen.getByLabelText('Search queue jobs');
    fireEvent.change(searchInput, { target: { value: 'ALPHA111' } });

    expect(screen.getByText('ALPHA111')).toBeDefined();
    expect(screen.queryByText('BETA222')).toBeNull();
  });

  it('navigates to TikTok Workspace via #tiktok and auto-routes TikTok links when Auto-Route is enabled', async () => {
    const ttSpy = vi.spyOn(tiktokApi, 'resolveTikTokVideo').mockResolvedValueOnce({
      ok: true,
      data: {
        videoId: '6718335390845095173',
        canonicalUrl: 'https://www.tiktok.com/@scout2015/video/6718335390845095173',
        title: 'Auto-Routed TikTok Clip',
        author: 'scout2015',
        embedUrl: 'https://www.tiktok.com/player/v1/6718335390845095173',
        embedStatus: 'unknown',
        metadataCapability: 'BASIC_METADATA',
        metadataFetchedAt: new Date().toISOString(),
        metadataExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        thumbnails: [],
        isExpired: false
      }
    });

    render(<App />);

    // Manual tab navigation works
    fireEvent.click(screen.getByTestId('tab-tiktok'));
    expect(window.location.hash).toBe('#tiktok');
    expect(screen.getByTestId('tiktok-workspace')).toBeDefined();

    // Return to Instagram, enable Auto-Route, submit TikTok URL
    fireEvent.click(screen.getByTestId('tab-instagram'));
    fireEvent.click(screen.getByTestId('auto-route-toggle'));
    expect(localStorage.getItem('snapora_auto_route')).toBe('true');

    const igInput = screen.getByPlaceholderText(/Paste your Instagram link/i);
    fireEvent.change(igInput, {
      target: { value: 'https://www.tiktok.com/@scout2015/video/6718335390845095173' }
    });
    fireEvent.click(screen.getByText('Fetch Media'));

    await waitFor(() => {
      expect(window.location.hash).toBe('#tiktok');
      expect(ttSpy).toHaveBeenCalledWith(
        'https://www.tiktok.com/@scout2015/video/6718335390845095173',
        expect.anything()
      );
      expect(screen.getByTestId('tiktok-metadata-card')).toBeDefined();
    });
  });
});
