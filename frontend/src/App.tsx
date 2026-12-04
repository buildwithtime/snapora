import React, { useState, useEffect } from 'react';
import { QueueProvider } from './context/QueueContext.js';
import { ProfileGalleryProvider } from './context/ProfileGalleryContext.js';
import { Header } from './components/Header.js';
import { UrlInputSection } from './components/UrlInputSection.js';
import { ProfileGallery } from './components/profile/ProfileGallery.js';
import { StatsBar } from './components/StatsBar.js';
import { QueueControls } from './components/QueueControls.js';
import { QueueList } from './components/QueueList.js';
import { SecurityBanner } from './components/SecurityBanner.js';
import { YouTubeWorkspace } from './features/youtube/YouTubeWorkspace.js';
import { PinterestWorkspace } from './features/pinterest/PinterestWorkspace.js';
import { TikTokWorkspace } from './features/tiktok/TikTokWorkspace.js';

export type WorkspaceTab = 'instagram' | 'redgifs' | 'youtube' | 'pinterest' | 'tiktok';

function resolveTabFromHash(hash: string): WorkspaceTab {
  if (hash === '#redgifs') return 'redgifs';
  if (hash === '#youtube') return 'youtube';
  if (hash === '#pinterest') return 'pinterest';
  if (hash === '#tiktok') return 'tiktok';
  return 'instagram';
}

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(() => {
    if (typeof window !== 'undefined') {
      return resolveTabFromHash(window.location.hash);
    }
    return 'instagram';
  });
  const [handoffUrl, setHandoffUrl] = useState<string | undefined>(undefined);
  const [handoffAutoResolve, setHandoffAutoResolve] = useState<boolean>(false);

  useEffect(() => {
    const handleHashChange = () => {
      setActiveTab(resolveTabFromHash(window.location.hash));
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const switchTab = (tab: WorkspaceTab, prefillUrl?: string, autoResolve = false) => {
    if (prefillUrl !== undefined) {
      setHandoffUrl(prefillUrl);
      setHandoffAutoResolve(autoResolve);
    } else {
      setHandoffUrl(undefined);
      setHandoffAutoResolve(false);
    }
    setActiveTab(tab);
    if (typeof window !== 'undefined') {
      window.location.hash = tab;
    }
  };

  return (
    <QueueProvider>
      <ProfileGalleryProvider>
        <div className="container">
          <Header onSelectWorkspace={(tab) => switchTab(tab)} />

          {/* Navigation Workspace Switcher */}
          <nav
            className="workspace-tabs"
            role="tablist"
            aria-label="Workspace Selection"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'instagram'}
              onClick={() => switchTab('instagram')}
              className={`btn workspace-tab-btn ${activeTab === 'instagram' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="tab-instagram"
            >
              📸 Instagram Queue
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'redgifs'}
              onClick={() => switchTab('redgifs')}
              className={`btn workspace-tab-btn ${activeTab === 'redgifs' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="tab-redgifs"
            >
              🔴 RedGIFs Queue
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'youtube'}
              onClick={() => switchTab('youtube')}
              className={`btn workspace-tab-btn ${activeTab === 'youtube' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="tab-youtube"
            >
              ▶️ YouTube Workspace
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'pinterest'}
              onClick={() => switchTab('pinterest')}
              className={`btn workspace-tab-btn ${activeTab === 'pinterest' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="tab-pinterest"
            >
              📌 Pinterest Workspace
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'tiktok'}
              onClick={() => switchTab('tiktok')}
              className={`btn workspace-tab-btn ${activeTab === 'tiktok' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="tab-tiktok"
            >
              🎵 TikTok Workspace
            </button>
          </nav>

          <main>
            {activeTab === 'instagram' ? (
              <>
                <UrlInputSection
                  workspaceMode="instagram"
                  onSwitchToYouTube={(url, autoResolve) => switchTab('youtube', url, autoResolve)}
                  onSwitchToPinterest={(url, autoResolve) => switchTab('pinterest', url, autoResolve)}
                  onSwitchToTikTok={(url, autoResolve) => switchTab('tiktok', url, autoResolve)}
                  onSwitchToRedGifs={() => switchTab('redgifs')}
                />
                <ProfileGallery />
                <StatsBar />
                <QueueControls />
                <QueueList />
              </>
            ) : activeTab === 'redgifs' ? (
              <div data-testid="redgifs-workspace">
                <UrlInputSection
                  workspaceMode="redgifs"
                  onSwitchToYouTube={(url, autoResolve) => switchTab('youtube', url, autoResolve)}
                  onSwitchToPinterest={(url, autoResolve) => switchTab('pinterest', url, autoResolve)}
                  onSwitchToTikTok={(url, autoResolve) => switchTab('tiktok', url, autoResolve)}
                />
                <StatsBar />
                <QueueControls />
                <QueueList platformFilter="redgifs" />
              </div>
            ) : activeTab === 'youtube' ? (
              <YouTubeWorkspace
                initialUrl={handoffUrl}
                autoResolveInitialUrl={handoffAutoResolve}
                onSwitchWorkspace={(tab, url) => switchTab(tab, url)}
              />
            ) : activeTab === 'pinterest' ? (
              <PinterestWorkspace
                initialUrl={handoffUrl}
                autoResolveInitialUrl={handoffAutoResolve}
                onSwitchWorkspace={(tab, url) => switchTab(tab, url)}
              />
            ) : (
              <TikTokWorkspace
                initialUrl={handoffUrl}
                autoResolveInitialUrl={handoffAutoResolve}
                onSwitchWorkspace={(tab, url) => switchTab(tab, url)}
              />
            )}
          </main>
          <SecurityBanner activeTab={activeTab} />
        </div>
      </ProfileGalleryProvider>
    </QueueProvider>
  );
};

export default App;
