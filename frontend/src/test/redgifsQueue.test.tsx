import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import * as storage from '../utils/storage.js';
import App from '../App.js';

vi.mock('../utils/storage.js', () => ({
  saveJobsToStorage: vi.fn(),
  loadJobsFromStorage: vi.fn().mockResolvedValue([]),
  clearAllJobsFromStorage: vi.fn().mockResolvedValue(undefined)
}));

describe('RedGIFs Multi-Link Queue & Multi-Resolution Download Suite', () => {
  const originalHash = window.location.hash;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(storage.loadJobsFromStorage).mockResolvedValue([]);
    vi.stubEnv('VITE_DEMO_MODE', 'false');
    localStorage.clear();
    window.location.hash = '';
  });

  afterEach(() => {
    window.location.hash = originalHash;
  });

  it('queues multiple RedGIFs links in sequential multi-link queue, defaults to HD best resolution, and allows alternate resolution downloads', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input.toString();

      if (urlStr.endsWith('/api/resolve')) {
        const parsed = init?.body ? JSON.parse(String(init.body)) : {};
        const reqUrl = String(parsed.url || '');
        const isSecond = reqUrl.includes('secondclip');
        const id = isSecond ? 'secondclip' : 'firstclip';

        return new Response(
          JSON.stringify({
            ok: true,
            status: 'media_download_available',
            provider: 'redgifs',
            platform: 'redgifs',
            shortcode: id,
            contentId: id,
            canonicalUrl: `https://www.redgifs.com/watch/${id}`,
            title: isSecond ? 'Second Clip' : 'First Clip',
            author: isSecond ? 'creator_b' : 'creator_a',
            downloadAvailable: true,
            media: [
              {
                id: `${id}_best`,
                postId: id,
                platform: 'redgifs',
                type: 'video',
                url: `https://thumbs4.redgifs.com/${id}.mp4`,
                previewUrl: `https://thumbs4.redgifs.com/${id}-poster.jpg`,
                thumbnailUrl: `https://thumbs4.redgifs.com/${id}-poster.jpg`,
                width: 1080,
                height: 1920,
                filename: `${id}.mp4`,
                provider: 'redgifs',
                downloadable: true,
                resolutionStatus: 'media_download_available',
                resolutions: [
                  {
                    quality: 'hd',
                    label: 'HD Best (1080×1920)',
                    url: `https://thumbs4.redgifs.com/${id}.mp4`,
                    type: 'video',
                    filename: `${id}_hd.mp4`,
                    width: 1080,
                    height: 1920,
                    isDefault: true
                  },
                  {
                    quality: 'sd',
                    label: 'SD Mobile',
                    url: `https://thumbs4.redgifs.com/${id}-mobile.mp4`,
                    type: 'video',
                    filename: `${id}_sd.mp4`
                  },
                  {
                    quality: 'gif',
                    label: 'Animated GIF',
                    url: `https://thumbs4.redgifs.com/${id}.gif`,
                    type: 'image',
                    filename: `${id}.gif`
                  }
                ]
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (urlStr.includes('/api/download?')) {
        return new Response(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]), {
          status: 200,
          headers: { 'Content-Type': 'video/mp4' }
        });
      }

      return new Response('Not found', { status: 404 });
    });

    // Navigate directly to RedGIFs multi-link tab
    render(<App />);
    fireEvent.click(screen.getByTestId('tab-redgifs'));
    expect(window.location.hash).toBe('#redgifs');
    expect(screen.getByTestId('redgifs-workspace')).toBeDefined();

    const textarea = screen.getByPlaceholderText(/Paste your RedGIFs link/i);
    fireEvent.change(textarea, {
      target: {
        value: 'https://www.redgifs.com/watch/FirstClip\nhttps://www.redgifs.com/watch/SecondClip'
      }
    });
    fireEvent.click(screen.getByText('Fetch Media'));

    // Both RedGIFs clips resolve sequentially in queue
    await waitFor(() => {
      expect(screen.getByText('firstclip')).toBeDefined();
      expect(screen.getByText('secondclip')).toBeDefined();
      expect(screen.getAllByTestId('media-download-btn')).toHaveLength(2);
    });

    // Highest resolution (HD Best) is selected by default
    const downloadBtns = screen.getAllByTestId('media-download-btn');
    expect(downloadBtns[0].textContent).toContain('HD Best (1080×1920)');

    // Clicking SD Mobile resolution option switches active download target and routes via /api/download
    const sdButtons = screen.getAllByTestId('resolution-option-sd');
    fireEvent.click(sdButtons[0]);
    expect(screen.getAllByTestId('media-download-btn')[0].textContent).toContain('SD Mobile');

    fireEvent.click(screen.getAllByTestId('media-download-btn')[0]);

    await waitFor(() => {
      const dlCall = fetchMock.mock.calls.find((c) => c[0].toString().includes('/api/download?'));
      expect(dlCall).toBeDefined();
      expect(dlCall?.[0].toString()).toContain('-mobile.mp4');
    });
    fetchMock.mockRestore();
  });
});
