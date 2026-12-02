import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PinterestWorkspace } from './PinterestWorkspace.js';
import * as pinterestApi from './services/pinterestApi.js';

describe('PinterestWorkspace Integration Suite', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  const mockPinData = {
    pinId: '123456789012345678',
    canonicalUrl: 'https://www.pinterest.com/pin/123456789012345678/',
    title: 'Minimalist Scandinavian Desk Setup',
    author: 'StudioNord',
    authorUrl: 'https://www.pinterest.com/studionord/',
    embedUrl: 'https://assets.pinterest.com/ext/embed.html?id=123456789012345678&src=oembed',
    embedStatus: 'unknown' as const,
    metadataCapability: 'BASIC_METADATA' as const,
    metadataFetchedAt: new Date().toISOString(),
    metadataExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    thumbnails: [
      {
        resolution: '236x',
        url: 'https://i.pinimg.com/236x/ab/cd/ef/sample.jpg',
        width: 236,
        height: 419,
        verified: true
      }
    ],
    isExpired: false
  };

  it('renders Pinterest workspace header, input, and empty history', () => {
    render(<PinterestWorkspace />);

    expect(screen.getByTestId('pinterest-workspace')).toBeDefined();
    expect(screen.getByText('Pinterest Public Pin Workspace')).toBeDefined();
    expect(screen.getByText('Public Pins Only')).toBeDefined();
    expect(screen.getByPlaceholderText(/Paste Pinterest Pin URL/i)).toBeDefined();
    expect(screen.getByTestId('pinterest-history-empty')).toBeDefined();
  });

  it('rejects board URLs cleanly and accepts canonical Pin URLs', async () => {
    render(<PinterestWorkspace />);

    const input = screen.getByPlaceholderText(/Paste Pinterest Pin URL/i);
    fireEvent.change(input, { target: { value: 'https://www.pinterest.com/studionord/workspace-ideas/' } });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeDefined();
      expect(screen.getByText(/boards.*not supported/i)).toBeDefined();
    });

    fireEvent.change(input, { target: { value: 'https://www.pinterest.com/pin/123456789012345678/' } });
    await waitFor(() => {
      expect(screen.getByText(/Canonical Pinterest Pin/i)).toBeDefined();
    });
  });

  it('resolves a Pinterest Pin, displays verified thumbnail download, sandboxed embed toggle, metadata, and history', async () => {
    vi.spyOn(pinterestApi, 'resolvePinterestPin').mockResolvedValueOnce({
      ok: true,
      data: mockPinData
    });

    render(<PinterestWorkspace />);

    const input = screen.getByPlaceholderText(/Paste Pinterest Pin URL/i);
    fireEvent.change(input, { target: { value: 'https://www.pinterest.com/pin/123456789012345678/' } });
    fireEvent.click(screen.getByRole('button', { name: /Resolve Pin/i }));

    await waitFor(() => {
      expect(screen.getByTestId('pinterest-embed-preview')).toBeDefined();
    });

    const downloadLink = screen.getByTestId('download-pinterest-thumb') as HTMLAnchorElement;
    expect(downloadLink.getAttribute('href')).toContain('/api/download?');
    expect(downloadLink.getAttribute('href')).toContain('i.pinimg.com');

    // Toggle interactive sandboxed embed
    fireEvent.click(screen.getByTestId('toggle-pinterest-embed'));
    const iframe = document.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-popups');
    expect(iframe?.getAttribute('src')).toContain('https://assets.pinterest.com/ext/embed.html?id=123456789012345678');

    expect(screen.getByTestId('pinterest-metadata-card')).toBeDefined();
    expect(screen.getByTestId('pinterest-history-item-123456789012345678')).toBeDefined();
  });

  it('supports Multi-Link Batch resolution for Pinterest Pins', async () => {
    const spy = vi.spyOn(pinterestApi, 'resolvePinterestPin')
      .mockResolvedValueOnce({ ok: true, data: mockPinData })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          ...mockPinData,
          pinId: '987654321098765432',
          canonicalUrl: 'https://www.pinterest.com/pin/987654321098765432/',
          title: 'Second Pin'
        }
      });

    render(<PinterestWorkspace />);

    fireEvent.click(screen.getByTestId('pin-mode-batch'));
    const textarea = screen.getByTestId('pin-batch-textarea');
    fireEvent.change(textarea, {
      target: {
        value: 'https://www.pinterest.com/pin/123456789012345678/\nhttps://pin.it/secondPin'
      }
    });

    await waitFor(() => {
      expect(screen.getByText(/2 valid Pin links/i)).toBeDefined();
    });

    fireEvent.click(screen.getByTestId('pin-batch-submit'));

    await waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('pinterest-history-item-123456789012345678')).toBeDefined();
      expect(screen.getByTestId('pinterest-history-item-987654321098765432')).toBeDefined();
    });
  });
});
