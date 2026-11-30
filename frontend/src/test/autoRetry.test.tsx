import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import App from '../App.js';

vi.mock('../utils/storage.js', () => ({
  saveJobsToStorage: vi.fn(),
  loadJobsFromStorage: vi.fn().mockResolvedValue([]),
  clearAllJobsFromStorage: vi.fn().mockResolvedValue(undefined)
}));

describe('Automatic 3-Attempt Retry Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('VITE_DEMO_MODE', 'false');
    if (typeof localStorage !== 'undefined') localStorage.clear();
    if (typeof sessionStorage !== 'undefined') sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('automatically retries failed links up to 3 times and displays retry progress badge', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let fetchCalls = 0;

    global.fetch = vi.fn().mockImplementation((input: any) => {
      const urlStr = String(input);
      if (urlStr.includes('/api/resolve')) {
        fetchCalls++;
        return Promise.resolve({
          ok: false,
          status: 500,
          headers: {
            get: (h: string) => (h.toLowerCase() === 'content-type' ? 'application/json' : null)
          },
          text: () =>
            Promise.resolve(
              JSON.stringify({
                ok: false,
                error: {
                  code: 'FETCH_ERROR',
                  message: 'Upstream server error'
                }
              })
            ),
          json: () =>
            Promise.resolve({
              ok: false,
              error: {
                code: 'FETCH_ERROR',
                message: 'Upstream server error'
              }
            })
        });
      }
      return Promise.resolve({
        ok: false,
        status: 404,
        headers: { get: () => null },
        text: () => Promise.resolve('{}'),
        json: () => Promise.resolve({})
      });
    });

    render(<App />);

    const textarea = screen.getByPlaceholderText(/Paste your Instagram link/i);
    const fetchBtn = screen.getByText('Fetch Media');

    fireEvent.change(textarea, {
      target: {
        value: 'https://www.instagram.com/p/FAIL_POST/'
      }
    });
    fireEvent.click(fetchBtn);

    // Initial attempt fails
    await waitFor(() => {
      expect(fetchCalls).toBe(1);
    });

    // Check auto-retry badge for attempt 1
    await waitFor(() => {
      expect(screen.getByText(/Auto-retrying \(1\/3\)\.\.\./i)).toBeDefined();
    });

    // Manual Retry button should also be visible and enabled
    const manualRetryBtn = screen.getByRole('button', { name: /Retry/i });
    expect(manualRetryBtn).toBeDefined();
    expect((manualRetryBtn as HTMLButtonElement).disabled).toBe(false);

    // Advance timers for 1st auto-retry delay (1000ms) + pacing delay
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });

    // Second call occurred automatically without user intervention
    expect(fetchCalls).toBe(2);
    expect(screen.getByText(/Auto-retrying \(2\/3\)\.\.\./i)).toBeDefined();

    // Advance timers for 2nd auto-retry delay (2000ms) + pacing delay
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });

    // Third call occurred automatically
    expect(fetchCalls).toBe(3);
    expect(screen.getByText(/Auto-retrying \(3\/3\)\.\.\./i)).toBeDefined();

    // Advance timers for 3rd auto-retry delay (4000ms) + pacing delay
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4500);
    });

    // Fourth call occurred (3rd auto-retry)
    expect(fetchCalls).toBe(4);

    // After 3 automatic retries have exhausted, auto-retrying stops
    expect(screen.queryByText(/Auto-retrying/i)).toBeNull();
    expect(screen.getByText(/Automatic retries exhausted \(3 attempts\)/i)).toBeDefined();

    // Advance time further to confirm no additional calls happen automatically
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000);
    });
    expect(fetchCalls).toBe(4);

    // Manual Retry button remains accessible and functional
    const retryBtn = screen.getByRole('button', { name: /Retry/i });
    expect(retryBtn).toBeDefined();
    expect((retryBtn as HTMLButtonElement).disabled).toBe(false);

    // Click manual Retry
    fireEvent.click(retryBtn);

    // Advance enough for queue runner pacing (200ms) but less than 1st auto-retry timer (1000ms)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    // Should immediately attempt fetch again (call 5)
    expect(fetchCalls).toBe(5);

    // Should restart auto-retry counter (attempt 1/3) for subsequent failures
    expect(screen.getByText(/Auto-retrying \(1\/3\)\.\.\./i)).toBeDefined();
  });

  it('recovers successfully when an auto-retry attempt succeeds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let fetchCalls = 0;

    global.fetch = vi.fn().mockImplementation((input: any) => {
      const urlStr = String(input);
      if (urlStr.includes('/api/resolve')) {
        fetchCalls++;
        if (fetchCalls === 1) {
          // First attempt fails
          return Promise.resolve({
            ok: false,
            status: 503,
            headers: {
              get: (h: string) => (h.toLowerCase() === 'content-type' ? 'application/json' : null)
            },
            text: () =>
              Promise.resolve(
                JSON.stringify({
                  ok: false,
                  error: { code: 'SERVER_UNAVAILABLE', message: 'Temporary glitch' }
                })
              ),
            json: () =>
              Promise.resolve({
                ok: false,
                error: { code: 'SERVER_UNAVAILABLE', message: 'Temporary glitch' }
              })
          });
        }
        // Second attempt (first auto-retry) succeeds!
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: {
            get: (h: string) => (h.toLowerCase() === 'content-type' ? 'application/json' : null)
          },
          text: () =>
            Promise.resolve(
              JSON.stringify({
                ok: true,
                status: 'ready',
                provider: 'public',
                shortcode: 'RECOVER_POST',
                author: 'naturelover',
                title: 'Beautiful Mountain View',
                media: [
                  {
                    id: 'm1',
                    type: 'image',
                    url: 'https://cdn.example.com/mountain.jpg',
                    filename: 'naturelover_RECOVER_POST_1.jpg'
                  }
                ]
              })
            ),
          json: () =>
            Promise.resolve({
              ok: true,
              status: 'ready',
              provider: 'public',
              shortcode: 'RECOVER_POST',
              author: 'naturelover',
              title: 'Beautiful Mountain View',
              media: [
                {
                  id: 'm1',
                  type: 'image',
                  url: 'https://cdn.example.com/mountain.jpg',
                  filename: 'naturelover_RECOVER_POST_1.jpg'
                }
              ]
            })
        });
      }
      return Promise.resolve({
        ok: false,
        status: 404,
        headers: { get: () => null },
        text: () => Promise.resolve('{}'),
        json: () => Promise.resolve({})
      });
    });

    render(<App />);

    const textarea = screen.getByPlaceholderText(/Paste your Instagram link/i);
    const fetchBtn = screen.getByText('Fetch Media');

    fireEvent.change(textarea, {
      target: {
        value: 'https://www.instagram.com/p/RECOVER_POST/'
      }
    });
    fireEvent.click(fetchBtn);

    // Initial attempt fails
    await waitFor(() => {
      expect(fetchCalls).toBe(1);
    });

    // Auto-retry is scheduled
    await waitFor(() => {
      expect(screen.getByText(/Auto-retrying \(1\/3\)\.\.\./i)).toBeDefined();
    });

    // Advance timer for 1st auto-retry (1000ms) + pacing delay
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });

    // Succeeded on 2nd fetch
    expect(fetchCalls).toBe(2);
    expect(screen.getByText('✓ Ready')).toBeDefined();

    // No auto-retry badge should remain
    expect(screen.queryByText(/Auto-retrying/i)).toBeNull();
  });
});
