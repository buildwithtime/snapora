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

export type WorkspaceTab = 'instagram' | 'youtube' | 'pinterest';

function resolveTabFromHash(hash: string): WorkspaceTab {
  if (hash === '#youtube') return 'youtube';
  if (hash === '#pinterest') return 'pinterest';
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

  useEffect(() => {
    const handleHashChange = () => {
      setActiveTab(resolveTabFromHash(window.location.hash));
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const switchTab = (tab: WorkspaceTab, prefillUrl?: string) => {
    if (prefillUrl !== undefined) {
      setHandoffUrl(prefillUrl);
    } else {
      setHandoffUrl(undefined);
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
          </nav>

          <main>
            {activeTab === 'instagram' ? (
              <>
                <UrlInputSection
                  onSwitchToYouTube={(url) => switchTab('youtube', url)}
                  onSwitchToPinterest={(url) => switchTab('pinterest', url)}
                />
                <ProfileGallery />
                <StatsBar />
                <QueueControls />
                <QueueList />
              </>
            ) : activeTab === 'youtube' ? (
              <YouTubeWorkspace
                initialUrl={handoffUrl}
                onSwitchWorkspace={(tab, url) => switchTab(tab, url)}
              />
            ) : (
              <PinterestWorkspace
                initialUrl={handoffUrl}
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
