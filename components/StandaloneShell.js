'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import { getCommonCopy, getLocaleConfig, localizeStudioPath } from '@/lib/locales';

const StudioLoading = () => <div role="status" className="h-full w-full flex items-center justify-center text-cyan-300"><span aria-hidden="true" className="animate-spin">◌</span><span className="sr-only">Loading Studio</span></div>;
// Import individual entries so opening one panel does not execute the package barrel.
const AssetsStudio = dynamic(() => import('studio/AssetsStudio'), { ssr: false, loading: StudioLoading });
const ImageStudio = dynamic(() => import('studio/ImageStudio'), { ssr: false, loading: StudioLoading });
const VideoStudio = dynamic(() => import('studio/VideoStudio'), { ssr: false, loading: StudioLoading });
const ClippingStudio = dynamic(() => import('studio/ClippingStudio'), { ssr: false, loading: StudioLoading });
const MotionControlStudio = dynamic(() => import('studio/MotionControlStudio'), { ssr: false, loading: StudioLoading });
const VibeMotionStudio = dynamic(() => import('studio/VibeMotionStudio'), { ssr: false, loading: StudioLoading });
const LipSyncStudio = dynamic(() => import('studio/LipSyncStudio'), { ssr: false, loading: StudioLoading });
const RecastStudio = dynamic(() => import('studio/RecastStudio'), { ssr: false, loading: StudioLoading });
const CinemaStudio = dynamic(() => import('studio/CinemaStudio'), { ssr: false, loading: StudioLoading });
const AudioStudio = dynamic(() => import('studio/AudioStudio'), { ssr: false, loading: StudioLoading });
const MarketingStudio = dynamic(() => import('studio/MarketingStudio'), { ssr: false, loading: StudioLoading });
const BuiltinWorkflowStudio = dynamic(() => import('studio/BuiltinWorkflowStudio'), { ssr: false, loading: StudioLoading });
const AgentStudio = dynamic(() => import('studio/AgentStudio'), { ssr: false, loading: StudioLoading });
const DesignAgentStudio = dynamic(() => import('studio/DesignAgentStudio'), { ssr: false, loading: StudioLoading });
const AppsStudio = dynamic(() => import('studio/AppsStudio'), { ssr: false, loading: StudioLoading });
const AiInfluencerStudio = dynamic(() => import('studio/AiInfluencerStudio'), { ssr: false, loading: StudioLoading });
const LayersStudio = dynamic(() => import('studio/LayersStudio'), { ssr: false, loading: StudioLoading });

// Preserve local edits and in-flight work after the first visit, but never
// initialize a tool the user has not opened.
function StudioPanel({ active, children }) {
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  if (!active && !visited) return null;
  return <div className={active ? 'h-full w-full' : 'hidden'}>{children}</div>;
}

// Tab/category ids, icons, and English `label` fallbacks are stable
// identifiers, not locale copy — the actual rendered label is resolved
// per-locale from `copy.tabs`/`copy.categories` via tabLabel()/categoryLabel()
// inside the component below, with these English strings as the fallback
// when a locale bundle is missing the key.
const TABS = [
  { id: 'assets', label: 'My assets', icon: <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 15l6-6 5 5 3-3 4 4"/></svg> },
  {
    id: 'image',
    label: 'Image Studio',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
        <circle cx="8.5" cy="8.5" r="1.5"/>
        <polyline points="21 15 16 10 5 21"/>
      </svg>
    )
  },
  {
    id: 'layers',
    label: 'Layers Studio',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="12 2 2 7 12 12 22 7 12 2"/>
        <polyline points="2 17 12 22 22 17"/>
        <polyline points="2 12 12 17 22 12"/>
      </svg>
    )
  },
  {
    id: 'video',
    label: 'Video Studio',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="23 7 16 12 23 17 23 7"/>
        <rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
      </svg>
    )
  },
  {
    id: 'audio',
    label: 'Audio Studio',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 18V5l12-2v13"/>
        <circle cx="6" cy="18" r="3"/>
        <circle cx="18" cy="16" r="3"/>
      </svg>
    )
  },
  {
    id: 'clipping',
    label: 'AI Clipping',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="6" cy="6" r="3"/>
        <circle cx="6" cy="18" r="3"/>
        <line x1="20" y1="4" x2="8.12" y2="15.88"/>
        <line x1="14.47" y1="14.47" x2="20" y2="20"/>
        <line x1="8.12" y1="8.12" x2="12" y2="12"/>
      </svg>
    )
  },
  {
    id: 'motion-control',
    label: 'Motion Control',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="5" r="3"/>
        <line x1="12" y1="8" x2="12" y2="14"/>
        <path d="M9 11l3 3 3-3"/>
        <path d="M7 21l5-5 5 5"/>
      </svg>
    )
  },
  {
    id: 'vibe-motion',
    label: 'Vibe Motion',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>
      </svg>
    )
  },
  {
    id: 'lipsync',
    label: 'Lip Sync',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/>
        <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
        <line x1="12" y1="19" x2="12" y2="22"/>
      </svg>
    )
  },
  {
    id: 'body-swap',
    label: 'Body Swap',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
        <circle cx="8.5" cy="7" r="4"/>
        <polyline points="17 11 19 13 23 9"/>
        <path d="M23 13v-2"/>
      </svg>
    )
  },
  {
    id: 'cinema',
    label: 'Cinema Studio',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/>
        <line x1="7" y1="2" x2="7" y2="22"/>
        <line x1="17" y1="2" x2="17" y2="22"/>
        <line x1="2" y1="12" x2="22" y2="12"/>
        <line x1="2" y1="7" x2="7" y2="7"/>
        <line x1="2" y1="17" x2="7" y2="17"/>
        <line x1="17" y1="17" x2="22" y2="17"/>
        <line x1="17" y1="7" x2="22" y2="7"/>
      </svg>
    )
  },
  {
    id: 'marketing',
    label: 'Marketing Studio',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
        <line x1="8" y1="9" x2="16" y2="9"/>
        <line x1="8" y1="13" x2="14" y2="13"/>
      </svg>
    )
  },
  {
    id: 'workflows',
    label: 'Workflows',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="6" height="6" rx="1"/>
        <rect x="15" y="3" width="6" height="6" rx="1"/>
        <rect x="9" y="15" width="6" height="6" rx="1"/>
        <path d="M6 9v3a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V9"/>
        <path d="M12 13v2"/>
      </svg>
    )
  },
  {
    id: 'agents',
    label: 'Agents',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="11" width="18" height="10" rx="2"/>
        <circle cx="12" cy="5" r="2"/>
        <path d="M12 7v4"/>
        <line x1="8" y1="16" x2="8.01" y2="16"/>
        <line x1="16" y1="16" x2="16.01" y2="16"/>
      </svg>
    )
  },
  {
    id: 'design-agent',
    label: 'Design Agent',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 19l7-7 3 3-7 7-3-3z"/>
        <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/>
        <path d="M2 2l7.586 7.586"/>
        <circle cx="11" cy="11" r="2"/>
      </svg>
    )
  },
  {
    id: 'apps',
    label: 'Explore Apps',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="7" height="7"/>
        <rect x="14" y="3" width="7" height="7"/>
        <rect x="14" y="14" width="7" height="7"/>
        <rect x="3" y="14" width="7" height="7"/>
      </svg>
    )
  },
  {
    id: 'ai-influencer',
    label: 'AI Influencer Studio',
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>
      </svg>
    )
  }
];

const NAVIGATION_CATEGORIES = [
  {
    id: 'create',
    label: 'Create',
    tag: 'CREATE',
    tabIds: ['image', 'video', 'layers', 'clipping'],
    icon: (
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="7" height="7" rx="1.5"/>
        <rect x="14" y="3" width="7" height="7" rx="1.5"/>
        <rect x="3" y="14" width="7" height="7" rx="1.5"/>
        <path d="M17.5 14v7M14 17.5h7"/>
      </svg>
    )
  },
  {
    id: 'images',
    label: 'Images',
    tag: 'IMAGE',
    tabIds: ['design-agent', 'cinema', 'ai-influencer'],
    icon: (
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="18" height="18" rx="2"/>
        <circle cx="8.5" cy="8.5" r="1.5"/>
        <path d="M21 15l-5-5L5 21"/>
      </svg>
    )
  },
  {
    id: 'video',
    label: 'Video',
    tag: 'VIDEO',
    tabIds: ['vibe-motion', 'motion-control', 'lipsync', 'body-swap', 'marketing'],
    icon: (
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="4" width="15" height="16" rx="2"/>
        <path d="M17 9l5-3v12l-5-3"/>
        <path d="M8 9l4 3-4 3z"/>
      </svg>
    )
  },
  {
    id: 'audio',
    label: 'Audio',
    tag: 'AUDIO',
    tabIds: ['audio'],
    icon: (
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 18V5l12-2v13"/>
        <circle cx="6" cy="18" r="3"/>
        <circle cx="18" cy="16" r="3"/>
      </svg>
    )
  },
  {
    id: 'agents-automation',
    label: 'Automation',
    tag: 'AGENTS',
    tabIds: ['workflows', 'agents'],
    icon: (
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="6" height="6" rx="1"/>
        <rect x="15" y="3" width="6" height="6" rx="1"/>
        <rect x="9" y="15" width="6" height="6" rx="1"/>
        <path d="M6 9v2a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V9"/>
        <path d="M12 13v2"/>
      </svg>
    )
  }
];

const CATEGORY_TAG = Object.fromEntries(NAVIGATION_CATEGORIES.map((category) => [category.id, category.tag]));

// Tabs whose Studio accepts files dropped onto the shell (also used for Ctrl+V image paste).
const FILE_DROP_TABS = ['image', 'layers', 'video', 'clipping', 'motion-control', 'lipsync', 'body-swap', 'audio', 'marketing'];

const TOP_LEVEL_TABS = ['assets', 'apps'].map((id) => TABS.find((tab) => tab.id === id));

const getNavigationCategory = (tabId) => (
  NAVIGATION_CATEGORIES.find((category) => category.tabIds.includes(tabId))
);

// 阶段 4.5.3：浏览器侧不再有任何供应商凭据存储键。
// 旧的本地密钥存储键已移除；生成能力只能由服务端 Provider 提供。
const NOTIFICATIONS_STORAGE_KEY = 'open_gen_notifications_v1';
const MAX_VISIBLE_NOTIFICATIONS = 3;

const notificationStorageKey = (accountId) => (
  accountId ? `${NOTIFICATIONS_STORAGE_KEY}:${accountId}` : `${NOTIFICATIONS_STORAGE_KEY}:unscoped`
);

const loadStoredNotifications = (accountId) => {
  if (typeof window === 'undefined') return [];

  try {
    const stored = JSON.parse(window.sessionStorage.getItem(notificationStorageKey(accountId)) || '[]');
    const now = Date.now();
    return Array.isArray(stored)
      ? stored.filter((notification) => notification.expiresAt > now).slice(0, MAX_VISIBLE_NOTIFICATIONS)
      : [];
  } catch {
    return [];
  }
};

const persistNotifications = (accountId, notifications) => {
  if (typeof window === 'undefined') return;

  try {
    window.sessionStorage.setItem(
      notificationStorageKey(accountId),
      JSON.stringify(notifications),
    );
  } catch {
    // Notification persistence is optional; rendering still works without storage.
  }
};

export default function StandaloneShell({ locale = 'zh' }) {
  const params = useParams();
  const slug = params?.slug || [];
  const idFromParams = params?.id;

  const copy = getCommonCopy(locale);
  const tabLabel = useCallback(
    (tabId) => tabId === 'assets' ? (locale === 'zh' ? '资产' : 'Assets') : copy.tabs?.[tabId] || TABS.find((t) => t.id === tabId)?.label || tabId,
    [copy, locale],
  );
  const categoryLabel = useCallback(
    (categoryId) => copy.categories?.[categoryId] || NAVIGATION_CATEGORIES.find((c) => c.id === categoryId)?.label || categoryId,
    [copy],
  );
  const studioPath = useCallback((tabId) => localizeStudioPath(locale, tabId), [locale]);

  // Initialize activeTab from URL slug/params or default to 'image'
  const getInitialTab = () => {
    if (idFromParams || slug.includes('workflow')) return 'workflows';
    if (slug.includes('agents')) return 'agents';
    if (slug.includes('design-agent')) return 'design-agent';
    if (slug.includes('apps')) return 'apps';
    const firstSegment = slug[0];
    if (firstSegment && TABS.find(t => t.id === firstSegment)) return firstSegment;
    return 'image';
  };
  
  const [apiKey, setApiKey] = useState(null);
  const [authStatus, setAuthStatus] = useState('checking');
  const [currentUser, setCurrentUser] = useState(null);
  const [logoutStatus, setLogoutStatus] = useState('idle');
  const accountMenuRef = useRef(null);
  const [activeTab, setActiveTab] = useState(getInitialTab());

  const [isHeaderVisible, setIsHeaderVisible] = useState(true);
  const [hasMounted, setHasMounted] = useState(false);

  // Sidebar Collapsed & Mobile Drawer State
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
    if (typeof window !== 'undefined') return localStorage.getItem('sidebar_collapsed') === 'true';
    return false;
  });
  const [isMobileOpen, setIsMobileOpen] = useState(false);
  const [openCategories, setOpenCategories] = useState(() => {
    const activeId = getNavigationCategory(getInitialTab())?.id;
    return { create: true, images: true, ...(activeId ? { [activeId]: true } : {}) };
  });
  const activeCategory = getNavigationCategory(activeTab);
  const [creditsBalance, setCreditsBalance] = useState(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState('');
  const [commandIndex, setCommandIndex] = useState(0);
  const commandInputRef = useRef(null);

  const toggleSidebar = useCallback(() => {
    setIsSidebarCollapsed(prev => {
      const next = !prev;
      localStorage.setItem('sidebar_collapsed', next ? 'true' : 'false');
      return next;
    });
  }, []);

  const handleCategoryToggle = useCallback((categoryId) => {
    const isCollapsedNavigation = isSidebarCollapsed && !isMobileOpen;

    if (!isCollapsedNavigation) {
      setOpenCategories((previous) => ({
        ...previous,
        [categoryId]: !previous[categoryId],
      }));
      return;
    }

    setOpenCategories((previous) => ({ ...previous, [categoryId]: true }));
    toggleSidebar();
  }, [isMobileOpen, isSidebarCollapsed, toggleSidebar]);

  useEffect(() => {
    if (activeCategory?.id) {
      setOpenCategories((previous) => (
        previous[activeCategory.id] ? previous : { ...previous, [activeCategory.id]: true }
      ));
    }
  }, [activeCategory?.id]);

  // Drag and Drop State
  const [isDragging, setIsDragging] = useState(false);
  const [pendingDrop, setPendingDrop] = useState(null);
  const droppedFiles = pendingDrop?.tab === activeTab ? pendingDrop.files : null;

  // Global generation notifications remain mounted while users switch studios.
  const [notifications, setNotifications] = useState([]);
  const [notificationsHydrated, setNotificationsHydrated] = useState(false);
  const [generationCounts, setGenerationCounts] = useState({});

  useEffect(() => {
    let active = true;

    fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })
      .then(async (response) => {
        if (!response.ok) throw new Error('AUTH_UNAVAILABLE');
        const result = await response.json();
        if (!active) return;
        if (result.user) {
          if (result.user.role === 'admin' && result.user.authLevel !== 'mfa') {
            const accountPath = locale === 'zh' ? '/account' : '/en/account';
            const nextPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
            window.location.replace(`${accountPath}?next=${encodeURIComponent(nextPath)}`);
            return;
          }
          setCurrentUser(result.user);
          setAuthStatus('authenticated');
          return;
        }

        setAuthStatus('unauthenticated');
        const nextPath = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        window.location.replace(`/login?next=${encodeURIComponent(nextPath)}`);
      })
      .catch(() => {
        if (active) setAuthStatus('error');
      });

    return () => { active = false; };
  }, [locale]);

  useEffect(() => {
    if (authStatus !== 'authenticated' || !currentUser?.id) return;
    setNotifications(loadStoredNotifications(currentUser.id));
    setNotificationsHydrated(true);
  }, [authStatus, currentUser?.id]);

  // Header balance chip reads the real available credits; failures stay blank ("—").
  useEffect(() => {
    if (authStatus !== 'authenticated' || !currentUser?.id) {
      setCreditsBalance(null);
      return undefined;
    }
    const controller = new AbortController();
    let active = true;
    fetch('/api/account/credits?limit=1', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        if (!active) return;
        const tenths = body?.credits?.availableTenths;
        if (typeof tenths !== 'string' || !/^\d+$/.test(tenths)) return;
        const value = BigInt(tenths);
        const whole = value / 10n;
        const fraction = value % 10n;
        setCreditsBalance(fraction === 0n ? whole.toString() : `${whole}.${fraction}`);
      })
      .catch(() => {});
    return () => {
      active = false;
      controller.abort();
    };
  }, [authStatus, currentUser?.id]);

  // Command palette (Ctrl/Cmd+K): client-side tool jump, no extra API.
  useEffect(() => {
    const handleCommandKey = (event) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandQuery('');
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', handleCommandKey);
    return () => window.removeEventListener('keydown', handleCommandKey);
  }, []);

  useEffect(() => {
    if (!commandOpen) return undefined;
    setCommandIndex(0);
    const timer = window.setTimeout(() => commandInputRef.current?.focus(), 0);
    const closeOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      setCommandOpen(false);
      setCommandQuery('');
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [commandOpen]);

  const pushNotification = useCallback((notif) => {
    const now = Date.now();
    const id = `notif-${Date.now()}-${Math.random()}`;
    const ttl = 12000;
    const entry = { ...notif, id, expiresAt: now + ttl };
    setNotifications((previous) => {
      const next = [
        ...previous.filter((notification) => notification.expiresAt > now),
        entry,
      ].slice(-MAX_VISIBLE_NOTIFICATIONS);
      persistNotifications(currentUser?.id, next);
      return next;
    });
  }, [currentUser?.id]);

  const dismissNotification = useCallback((id) => {
    setNotifications((previous) => {
      const next = previous.filter((notification) => notification.id !== id);
      persistNotifications(currentUser?.id, next);
      return next;
    });
  }, [currentUser?.id]);

  useEffect(() => {
    if (!notificationsHydrated) return;

    persistNotifications(currentUser?.id, notifications);
  }, [currentUser?.id, notifications, notificationsHydrated]);

  useEffect(() => {
    if (notifications.length === 0) return undefined;

    const nextExpiry = Math.min(...notifications.map((notification) => notification.expiresAt));
    const timer = window.setTimeout(() => {
      const now = Date.now();
      setNotifications((previous) => previous.filter((notification) => notification.expiresAt > now));
    }, Math.max(0, nextExpiry - Date.now()));

    return () => window.clearTimeout(timer);
  }, [notifications]);

  const accountPath = locale === 'zh' ? '/account' : '/en/account';

  const handleLocaleChange = useCallback((event) => {
    const nextLocale = event.target.value;
    if (nextLocale === locale) return;
    const currentRoot = getLocaleConfig(locale).rootPath;
    let pathname = window.location.pathname;
    if (currentRoot && (pathname === currentRoot || pathname.startsWith(`${currentRoot}/`))) {
      pathname = pathname.slice(currentRoot.length) || '/studio';
    } else if (locale === 'zh' && (pathname === '/zh' || pathname.startsWith('/zh/'))) {
      pathname = pathname.slice('/zh'.length) || '/studio';
    }
    const nextRoot = getLocaleConfig(nextLocale).rootPath;
    const nextPath = `${nextRoot}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
    window.location.assign(`${nextPath}${window.location.search}${window.location.hash}`);
  }, [locale]);

  const handleLogout = useCallback(async () => {
    setLogoutStatus('busy');
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      if (response.status !== 204) throw new Error('LOGOUT_UNAVAILABLE');
      window.location.replace('/login');
    } catch {
      setLogoutStatus('error');
    }
  }, []);

  useEffect(() => {
    const closeAccountMenuOnOutsidePointer = (event) => {
      const menu = accountMenuRef.current;
      if (!menu?.open || menu.contains(event.target)) return;
      menu.open = false;
    };
    const closeAccountMenuOnEscape = (event) => {
      const menu = accountMenuRef.current;
      if (event.key !== 'Escape' || !menu?.open) return;
      menu.open = false;
      menu.querySelector('summary')?.focus();
    };

    document.addEventListener('pointerdown', closeAccountMenuOnOutsidePointer);
    document.addEventListener('keydown', closeAccountMenuOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeAccountMenuOnOutsidePointer);
      document.removeEventListener('keydown', closeAccountMenuOnEscape);
    };
  }, []);

  const makeSuccessCallback = useCallback((tabId) => (data) => {
    const tab = TABS.find(t => t.id === tabId);
    pushNotification({
      type: 'success',
      tabId,
      label: tab?.label || tabId,
      resultUrl: data?.url || null,
    });
  }, [pushNotification]);

  const makeErrorCallback = useCallback((tabId) => (errorOrMessage) => {
    const tab = TABS.find(t => t.id === tabId);
    const message = typeof errorOrMessage === 'string'
      ? errorOrMessage
      : (errorOrMessage?.message || errorOrMessage?.error || String(errorOrMessage || 'Generation failed'));
    pushNotification({ type: 'error', tabId, label: tab?.label || tabId, message });
  }, [pushNotification]);

  const makeGenerationStartCallback = useCallback((tabId) => () => {
    setGenerationCounts((previous) => ({
      ...previous,
      [tabId]: (previous[tabId] || 0) + 1,
    }));
  }, []);

  const makeGenerationEndCallback = useCallback((tabId) => () => {
    setGenerationCounts((previous) => {
      const currentCount = previous[tabId] || 0;
      if (currentCount <= 1) {
        const next = { ...previous };
        delete next[tabId];
        return next;
      }

      return {
        ...previous,
        [tabId]: currentCount - 1,
      };
    });
  }, []);

  const activeGenerations = TABS
    .filter((tab) => generationCounts[tab.id] > 0)
    .map((tab) => ({
      tabId: tab.id,
      label: tabLabel(tab.id),
      count: generationCounts[tab.id],
    }));
  const activeTaskCount = activeGenerations.reduce((total, generation) => total + generation.count, 0);
  const isRailCollapsed = isSidebarCollapsed && !isMobileOpen;

  // Popstate event listener to sync tab state with URL on back/forward navigation
  useEffect(() => {
    const handlePopState = () => {
      const path = window.location.pathname;
      // Strip the locale root prefix (if any) before reading the
      // /studio/<tab> segment, so this works for both /studio/<tab> and
      // /<locale>/studio/<tab>.
      const { rootPath } = getLocaleConfig(locale);
      const localeAwarePath = rootPath && path.startsWith(rootPath)
        ? path.slice(rootPath.length)
        : locale === 'zh' && (path === '/zh' || path.startsWith('/zh/'))
          ? path.slice('/zh'.length)
          : path;
      const segments = localeAwarePath.split('/').filter(Boolean);
      const tabId = segments[1] || 'image';
      if (TABS.find(t => t.id === tabId)) {
        setActiveTab(tabId);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [locale]);

  const handleTabChange = useCallback((tabId) => {
    window.history.pushState(null, '', studioPath(tabId));
    setActiveTab(tabId);
  }, [studioPath]);

  const handleOpenNotification = useCallback((notification) => {
    handleTabChange(notification.tabId);
    dismissNotification(notification.id);
  }, [dismissNotification, handleTabChange]);

  const handleTabClick = (e, tabId) => {
    if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      handleTabChange(tabId);
      return true;
    }
    return false;
  };

  const handleNavigationItemClick = (event, tabId) => {
    if (handleTabClick(event, tabId)) {
      setIsMobileOpen(false);
    }
  };

  const commandResults = TABS.filter((tab) => {
    const query = commandQuery.trim().toLowerCase();
    if (!query) return true;
    return String(tabLabel(tab.id) || '').toLowerCase().includes(query) || tab.id.toLowerCase().includes(query);
  });

  const openToolFromCommand = (tabId) => {
    setCommandOpen(false);
    setCommandQuery('');
    setCommandIndex(0);
    handleTabChange(tabId);
    setIsMobileOpen(false);
  };

  const activeCommandIndex = commandResults.length > 0
    ? Math.min(commandIndex, commandResults.length - 1)
    : 0;

  const handleCommandKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setCommandOpen(false);
      setCommandQuery('');
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (commandResults.length === 0) return;
      event.preventDefault();
      setCommandIndex((current) => {
        const currentSafe = Math.min(current, commandResults.length - 1);
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        return (currentSafe + offset + commandResults.length) % commandResults.length;
      });
      return;
    }
    if (event.key === 'Enter' && commandResults.length > 0) {
      event.preventDefault();
      const selected = commandResults[activeCommandIndex] || commandResults[0];
      openToolFromCommand(selected.id);
    }
  };

  // Only Design Agent starts in fullscreen; workflow links open the read-only list.
  useEffect(() => {
    setIsHeaderVisible(activeTab !== 'design-agent');
  }, [activeTab]);

  // Only Design Agent still loads global builder CSS in this shell.
  useEffect(() => {
    if (activeTab !== 'design-agent' && sessionStorage.getItem('fromDesignAgent')) {
      sessionStorage.removeItem('fromDesignAgent');
      window.location.reload();
    }
  }, [activeTab]);

  useEffect(() => {
    setHasMounted(true);
    // 阶段 4.5.3：不再从 localStorage 恢复任何供应商密钥，也不再写 cookie。
    // 显式清空状态，避免任何历史值经由 state 回流到下游组件。
    setApiKey(null);
  }, []);

  // 阶段 4.5.3：移除了 axios 请求拦截器与余额轮询。
  // 旧实现把浏览器里的供应商密钥注入所有内部代理请求，并周期性向供应商查询余额；
  // 两者都以「浏览器持有凭据」为前提，与阶段 4 Provider 契约冲突。

  // Drag and Drop Handlers
  const handleDragOver = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleDragEnter = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    const isFileDrag = e.dataTransfer.types && Array.from(e.dataTransfer.types).includes('Files');
    if (isFileDrag && e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      setIsDragging(true);
    }
  }, []);

  const handleDragLeave = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    // Only set to false if we're leaving the container itself, not moving between children
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0 && FILE_DROP_TABS.includes(activeTab)) {
      setPendingDrop({ tab: activeTab, files });
    }
  }, [activeTab]);

  const handleFilesHandled = useCallback(() => {
    setPendingDrop((current) => current === pendingDrop ? null : current);
  }, [pendingDrop]);

  // Ctrl/Cmd+V：把剪贴板里的图片文件投递给当前激活的 Studio，复用拖入的 pendingDrop 通道。
  useEffect(() => {
    if (authStatus !== 'authenticated') return undefined;
    const handlePaste = (event) => {
      if (!FILE_DROP_TABS.includes(activeTab)) return;
      const files = Array.from(event.clipboardData?.files || []).filter((file) => file && file.type.startsWith('image/'));
      if (files.length === 0) return;
      event.preventDefault();
      setPendingDrop({ tab: activeTab, files });
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [activeTab, authStatus]);

  if (!hasMounted || authStatus !== 'authenticated') return (
    <div className="min-h-screen bg-[var(--bg)] flex items-center justify-center">
      {authStatus === 'error'
        ? <p role="alert" className="text-sm text-[var(--ink-2)]">暂时无法验证登录状态，请刷新页面重试。</p>
        : <div role="status" aria-label="正在验证登录状态" className="animate-spin text-[var(--cyan)] text-3xl">◌</div>}
    </div>
  );

  // Provider 是否可用只影响生成调用；未配置时保留完整工作区和导航，
  // 具体生成操作由各 Studio 的 fail-closed 检查拒绝，不替换整站页面。

  return (
    <div 
      className="h-screen bg-[var(--bg)] flex flex-col overflow-hidden text-[var(--ink-1)] relative"
      onDragOver={handleDragOver}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag Overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-[100] bg-[var(--bg)]/85 border-2 border-dashed border-[var(--cyan)]/45 flex items-center justify-center pointer-events-none">
          <div className="bg-[var(--s2)] p-8 rounded-[var(--r-xl)] border border-[var(--line-strong)] flex flex-col items-center gap-4">
            <div className="w-16 h-16 bg-[var(--cyan)] rounded-[var(--r-lg)] flex items-center justify-center">
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#041417" strokeWidth="2.5">
                <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12"/>
              </svg>
            </div>
            <div className="flex flex-col items-center">
              <span className="text-lg font-semibold text-[var(--ink-1)]">{copy.shell.dropHere}</span>
              <span className="text-[13px] text-[var(--ink-3)]">{copy.shell.dropHereHint}</span>
            </div>
          </div>
        </div>
      )}

      {/* Header */}
      {isHeaderVisible && (
        <header className="flex-shrink-0 h-11 border-b border-[var(--line)] grid grid-cols-[1fr_auto_1fr] items-center px-3.5 bg-[rgba(8,10,12,0.92)] z-50 gap-3">
          {/* Left: Mobile menu toggle + Logo + Desktop Sidebar Toggle */}
          <div className="flex items-center gap-2 min-w-0">
            {/* Mobile drawer toggle */}
            <button
              onClick={() => setIsMobileOpen(!isMobileOpen)}
              className="md:hidden p-1.5 rounded-[var(--r-md)] text-[var(--ink-3)] hover:bg-[var(--s3)] hover:text-[var(--ink-1)] transition-colors"
              aria-label={copy.shell.toggleNavMenu}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            </button>

            {/* Desktop Sidebar Toggle Button (Single Toggle Button) */}
            <div className="hidden md:block relative group">
              <button
                onClick={toggleSidebar}
                className="flex items-center justify-center w-8 h-8 rounded-[var(--r-md)] text-[var(--ink-3)] hover:bg-[var(--s3)] hover:text-[var(--ink-1)] transition-colors"
                aria-label={isSidebarCollapsed ? copy.shell.expandSidebar : copy.shell.collapseSidebar}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className={`transition-transform duration-300 ${isSidebarCollapsed ? 'rotate-180' : ''}`}
                >
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <path d="M9 3v18" />
                  <path d="M14 9l-3 3 3 3" />
                </svg>
              </button>
              {/* Custom Tooltip */}
              <div className="absolute left-0 top-full mt-2 px-2.5 py-1 bg-[var(--s2)] text-[var(--ink-2)] text-[11px] font-medium rounded-[var(--r-sm)] border border-[var(--line-strong)] opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity duration-150 z-50 whitespace-nowrap">
                {isSidebarCollapsed ? copy.shell.expandSidebar : copy.shell.collapseSidebar}
              </div>
            </div>

            {/* Logo & Title */}
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 bg-[var(--cyan)] rounded-[var(--r-md)] flex items-center justify-center">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#041417" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>
                </svg>
              </div>
              <span className="text-[13px] font-semibold tracking-tight hidden sm:block text-[var(--ink-1)]">
                {copy.shell.brand}
              </span>
            </div>
          </div>

          {/* Active Tab Breadcrumb Badge */}
          <div className="hidden lg:flex items-center gap-1.5 h-6 px-2.5 rounded-full bg-[var(--s2)] border border-[var(--line)] text-[11.5px] text-[var(--ink-2)] max-w-[220px]">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--cyan)] flex-none" />
            <span className="font-medium text-[var(--ink-1)] truncate">
              {tabLabel(activeTab) || copy.shell.studioFallback}
            </span>
          </div>

          {/* Right: Actions */}
          <div className="flex-shrink-0 flex items-center justify-end gap-1 sm:gap-1.5">
            <button
              type="button"
              onClick={() => { setCommandQuery(''); setCommandOpen(true); }}
              aria-label={copy.shell.searchTools}
              aria-haspopup="dialog"
              aria-expanded={commandOpen}
              title={copy.shell.searchTools}
              className="flex h-8 w-8 items-center justify-center rounded-[var(--r-md)] text-[var(--ink-3)] transition-colors hover:bg-[var(--s3)] hover:text-[var(--ink-1)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan-hi)]"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>
            </button>

            <a
              href={accountPath}
              title={copy.shell.accountCenterLink}
              aria-label={`${copy.shell.balanceLabel} ${creditsBalance ?? '—'} ${copy.shell.creditUnit}`}
              className="hidden h-8 items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--s2)] px-2.5 text-[11px] text-[var(--ink-3)] transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--s3)] sm:flex"
            >
              <span>{copy.shell.balanceLabel}</span>
              <span className="font-mono text-[12px] font-semibold tracking-[0.01em] text-[var(--cyan-hi)]" data-testid="header-credit-balance">{creditsBalance ?? '—'}</span>
              <span>{copy.shell.creditUnit}</span>
            </a>

            <a
              href={accountPath}
              title={copy.shell.accountCenterLink}
              className="hidden h-8 items-center gap-1.5 rounded-full px-2 text-[11.5px] text-[var(--ink-2)] transition-colors hover:bg-[var(--s3)] sm:flex"
            >
              <span className="h-1.5 w-1.5 flex-none rounded-full bg-[var(--cyan)]" aria-hidden="true" />
              <span className="font-mono tabular-nums">{activeTaskCount}</span>
              <span>{copy.shell.taskUnit}</span>
            </a>

            <details ref={accountMenuRef} className="relative">
              <summary
                aria-label={copy.account.menuLabel}
                className="flex h-8 max-w-[200px] cursor-pointer list-none items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--s2)] px-2 text-[12px] font-medium text-[var(--ink-2)] transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--s3)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan-hi)] sm:px-2.5 [&::-webkit-details-marker]:hidden"
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-[var(--cyan)]/25 bg-[var(--cyan-wash)] text-[10px] font-semibold text-[var(--cyan-hi)]" aria-hidden="true">{currentUser?.email?.[0]?.toUpperCase() || 'U'}</span>
                <span className="hidden max-w-[130px] truncate sm:inline">{currentUser?.email || copy.account.openCenter}</span>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>
              </summary>
              <div className="absolute right-0 top-full z-[120] mt-2 w-64 overflow-hidden rounded-[var(--r-lg)] border border-[var(--line-strong)] bg-[var(--s1)] p-1.5 shadow-xl">
                <div className="border-b border-[var(--line)] px-3 py-2.5">
                  <p className="text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--ink-3)]">{copy.account.signedInAs}</p>
                  <p className="mt-1 truncate text-xs text-[var(--ink-2)]">{currentUser?.email}</p>
                </div>
                <a href={accountPath} className="mt-1 flex min-h-10 items-center rounded-[var(--r-md)] px-3 text-[12.5px] text-[var(--ink-2)] transition-colors hover:bg-[var(--s3)] hover:text-[var(--ink-1)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan-hi)]">{copy.account.openCenter}</a>
                <button type="button" onClick={handleLogout} disabled={logoutStatus === 'busy'} className="flex min-h-10 w-full items-center rounded-[var(--r-md)] px-3 text-left text-[12.5px] text-[var(--ink-3)] transition-colors hover:bg-[var(--s3)] hover:text-[var(--ink-1)] disabled:cursor-wait disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan-hi)]">{logoutStatus === 'busy' ? copy.account.signingOut : copy.account.signOut}</button>
                {logoutStatus === 'error' && <p role="alert" className="px-3 pb-2 text-xs text-[var(--danger)]">{copy.account.signOutError}</p>}
              </div>
            </details>

            <label className="sr-only" htmlFor="studio-language">{copy.shell.language}</label>
            <select
              id="studio-language"
              aria-label={copy.shell.language}
              data-testid="language-selector"
              value={locale}
              onChange={handleLocaleChange}
              className="h-8 max-w-[110px] cursor-pointer rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--s2)] px-2 text-[12px] font-medium text-[var(--ink-2)] outline-none transition-colors hover:border-[var(--line-strong)] hover:text-[var(--ink-1)] focus-visible:border-[var(--cyan)]/50"
            >
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
          </div>
        </header>
      )}

      {/* Main Body Layout: Left Sidebar + Studio Content Area */}
      <div className="flex-1 min-h-0 flex relative overflow-hidden">
        {/* Mobile Backdrop Overlay */}
        {isMobileOpen && (
          <div 
            className="fixed inset-0 bg-black/65 z-40 md:hidden animate-fade-in"
            onClick={() => setIsMobileOpen(false)}
          />
        )}

        {/* Left Sidebar Navigation */}
        {isHeaderVisible && (
          <aside
            className={`
              fixed top-11 bottom-0 left-0 md:static md:h-full z-30 bg-[var(--s1)] border-r border-[var(--line)] flex flex-col transition-all duration-300 ease-in-out flex-shrink-0 select-none
              ${isMobileOpen ? 'translate-x-0 w-[206px] z-50' : '-translate-x-full md:translate-x-0'}
              ${isSidebarCollapsed ? 'md:w-16' : 'md:w-[206px]'}
            `}
          >
            <nav aria-label={copy.shell.studioNavigation} className="flex-1 overflow-y-auto overflow-x-hidden scrollbar-none py-2 px-2">
              {isRailCollapsed ? (
                <div className="space-y-1">
                  {NAVIGATION_CATEGORIES.map((category) => {
                    const isCategoryActive = activeCategory?.id === category.id;
                    const label = categoryLabel(category.id);
                    return (
                      <button
                        key={category.id}
                        type="button"
                        onClick={() => handleCategoryToggle(category.id)}
                        aria-label={label}
                        title={label}
                        className={`relative mx-auto flex h-10 w-10 items-center justify-center rounded-[var(--r-md)] transition-colors duration-150 ${isCategoryActive ? 'bg-[var(--cyan-wash)] text-[var(--cyan)]' : 'text-[#58626b] hover:bg-[var(--s3)] hover:text-[var(--ink-2)]'}`}
                      >
                        {isCategoryActive && (
                          <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-[var(--cyan)]" />
                        )}
                        {category.icon}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div>
                  {NAVIGATION_CATEGORIES.map((category) => {
                    const label = categoryLabel(category.id);
                    const isOpen = Boolean(openCategories[category.id]);
                    const panelId = `navigation-category-${category.id}`;
                    return (
                      <div key={category.id} className="first:mt-0 mt-0.5">
                        <button
                          type="button"
                          onClick={() => handleCategoryToggle(category.id)}
                          aria-expanded={isOpen}
                          aria-controls={isOpen ? panelId : undefined}
                          className="flex w-full items-center gap-1.5 px-2 pb-1.5 pt-2 text-left text-[11px] tracking-[0.02em] text-[var(--ink-3)] transition-colors hover:text-[var(--ink-2)]"
                        >
                          <span>{label}</span>
                          <em className="font-mono text-[8.5px] not-italic tracking-[0.1em] text-[#4b555e]">{CATEGORY_TAG[category.id]}</em>
                          <svg
                            width="11"
                            height="11"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                            className={`ml-auto text-[#5a646d] transition-transform duration-200 ${isOpen ? '' : '-rotate-90'}`}
                          >
                            <path d="m6 9 6 6 6-6" />
                          </svg>
                        </button>
                        {isOpen && (
                          <div
                            id={panelId}
                            role="group"
                            aria-label={`${label} ${copy.shell.toolsSuffix}`}
                            className="flex flex-col gap-px"
                          >
                            {category.tabIds.map((tabId) => {
                              const tab = TABS.find((item) => item.id === tabId);
                              if (!tab) return null;
                              const isActive = activeTab === tab.id;
                              return (
                                <a
                                  key={tab.id}
                                  href={studioPath(tab.id)}
                                  onClick={(event) => handleNavigationItemClick(event, tab.id)}
                                  aria-current={isActive ? 'page' : undefined}
                                  className={`
                                    group relative flex h-[31px] items-center gap-2 whitespace-nowrap rounded-[var(--r-md)] px-2.5 text-[12.5px] transition-colors duration-150
                                    ${isActive
                                      ? 'bg-[var(--cyan-wash)] text-[var(--ink-1)]'
                                      : 'text-[var(--ink-2)] hover:bg-[var(--s2)] hover:text-[var(--ink-1)]'
                                    }
                                  `}
                                >
                                  {isActive && (
                                    <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-[var(--cyan)]" />
                                  )}
                                  <span className={`flex-none ${isActive ? 'text-[var(--cyan)]' : 'text-[#58626b] group-hover:text-[var(--ink-2)]'}`}>
                                    {tab.icon}
                                  </span>
                                  <span className="truncate">{tabLabel(tab.id)}</span>
                                </a>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className={`mt-2 border-t border-[var(--line)] pt-1.5 ${isRailCollapsed ? 'space-y-1' : 'flex flex-col gap-px'}`}>
                {TOP_LEVEL_TABS.map((tab) => (
                  <a
                    key={tab.id}
                    href={studioPath(tab.id)}
                    onClick={(event) => handleNavigationItemClick(event, tab.id)}
                    aria-current={activeTab === tab.id ? 'page' : undefined}
                    aria-label={tabLabel(tab.id)}
                    title={isRailCollapsed ? tabLabel(tab.id) : undefined}
                    className={`
                      group relative flex items-center whitespace-nowrap rounded-[var(--r-md)] text-[12.5px] transition-colors duration-150
                      ${isRailCollapsed ? 'mx-auto h-10 w-10 justify-center' : 'h-[31px] w-full gap-2 px-2.5'}
                      ${activeTab === tab.id
                        ? 'bg-[var(--cyan-wash)] text-[var(--ink-1)]'
                        : 'text-[var(--ink-2)] hover:bg-[var(--s2)] hover:text-[var(--ink-1)]'
                      }
                    `}
                  >
                    {activeTab === tab.id && (
                      <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-[var(--cyan)]" />
                    )}
                    <span className={`flex-none ${activeTab === tab.id ? 'text-[var(--cyan)]' : 'text-[#58626b] group-hover:text-[var(--ink-2)]'}`}>
                      {tab.icon}
                    </span>
                    {!isRailCollapsed && (
                      <span className="truncate">{tabLabel(tab.id)}</span>
                    )}
                  </a>
                ))}
              </div>
            </nav>
          </aside>
        )}

        {/* Studio Content */}
        <div className="flex-1 min-h-0 h-full relative overflow-hidden bg-[var(--bg)]" style={{ backgroundImage: 'radial-gradient(760px 260px at 50% -140px, rgba(34,211,238,.09), transparent 70%)' }}>
        {activeTab === 'assets' && <AssetsStudio key={`assets-${currentUser?.id || 'anonymous'}`} accountId={currentUser?.id || null} active locale={locale} />}
        <StudioPanel active={activeTab === 'image'}>
          <ImageStudio key={`image-studio-${currentUser?.id || 'anonymous'}`} apiKey={apiKey} accountId={currentUser?.id || null} locale={locale} droppedFiles={activeTab === 'image' ? droppedFiles : null} onFilesHandled={handleFilesHandled} onGenerationStart={makeGenerationStartCallback('image')} onGenerationEnd={makeGenerationEndCallback('image')} onGenerationComplete={makeSuccessCallback('image')} onGenerationError={makeErrorCallback('image')} />
        </StudioPanel>
        <StudioPanel active={activeTab === 'layers'}>
          <LayersStudio apiKey={apiKey} locale={locale} droppedFiles={activeTab === 'layers' ? droppedFiles : null} onFilesHandled={handleFilesHandled} onGenerationStart={makeGenerationStartCallback('layers')} onGenerationEnd={makeGenerationEndCallback('layers')} onGenerationComplete={makeSuccessCallback('layers')} onGenerationError={makeErrorCallback('layers')} />
        </StudioPanel>
        <StudioPanel active={activeTab === 'video'}>
          <VideoStudio key={`video-studio-${currentUser?.id || 'anonymous'}`} apiKey={apiKey} accountId={currentUser?.id || null} locale={locale} droppedFiles={activeTab === 'video' ? droppedFiles : null} onFilesHandled={handleFilesHandled} onGenerationStart={makeGenerationStartCallback('video')} onGenerationEnd={makeGenerationEndCallback('video')} onGenerationComplete={makeSuccessCallback('video')} onGenerationError={makeErrorCallback('video')} />
        </StudioPanel>
        <StudioPanel active={activeTab === 'clipping'}>
          <ClippingStudio apiKey={apiKey} locale={locale} droppedFiles={activeTab === 'clipping' ? droppedFiles : null} onFilesHandled={handleFilesHandled} onGenerationStart={makeGenerationStartCallback('clipping')} onGenerationEnd={makeGenerationEndCallback('clipping')} onGenerationComplete={makeSuccessCallback('clipping')} onGenerationError={makeErrorCallback('clipping')} />
        </StudioPanel>
        <StudioPanel active={activeTab === 'motion-control'}>
          <MotionControlStudio apiKey={apiKey} locale={locale} droppedFiles={activeTab === 'motion-control' ? droppedFiles : null} onFilesHandled={handleFilesHandled} onGenerationStart={makeGenerationStartCallback('motion-control')} onGenerationEnd={makeGenerationEndCallback('motion-control')} onGenerationComplete={makeSuccessCallback('motion-control')} onGenerationError={makeErrorCallback('motion-control')} />
        </StudioPanel>
        <StudioPanel active={activeTab === 'vibe-motion'}>
          <VibeMotionStudio apiKey={apiKey} locale={locale} onGenerationStart={makeGenerationStartCallback('vibe-motion')} onGenerationEnd={makeGenerationEndCallback('vibe-motion')} onGenerationComplete={makeSuccessCallback('vibe-motion')} onGenerationError={makeErrorCallback('vibe-motion')} />
        </StudioPanel>
        <StudioPanel active={activeTab === 'lipsync'}>
          <LipSyncStudio apiKey={apiKey} locale={locale} droppedFiles={activeTab === 'lipsync' ? droppedFiles : null} onFilesHandled={handleFilesHandled} onGenerationStart={makeGenerationStartCallback('lipsync')} onGenerationEnd={makeGenerationEndCallback('lipsync')} onGenerationComplete={makeSuccessCallback('lipsync')} onGenerationError={makeErrorCallback('lipsync')} />
        </StudioPanel>
        <StudioPanel active={activeTab === 'body-swap'}>
          <RecastStudio apiKey={apiKey} locale={locale} droppedFiles={activeTab === 'body-swap' ? droppedFiles : null} onFilesHandled={handleFilesHandled} onGenerationStart={makeGenerationStartCallback('body-swap')} onGenerationEnd={makeGenerationEndCallback('body-swap')} onGenerationComplete={makeSuccessCallback('body-swap')} onGenerationError={makeErrorCallback('body-swap')} />
        </StudioPanel>
        <StudioPanel active={activeTab === 'cinema'}>
          <CinemaStudio apiKey={apiKey} locale={locale} onGenerationStart={makeGenerationStartCallback('cinema')} onGenerationEnd={makeGenerationEndCallback('cinema')} onGenerationComplete={makeSuccessCallback('cinema')} onGenerationError={makeErrorCallback('cinema')} />
        </StudioPanel>
        <StudioPanel active={activeTab === 'audio'}>
          <AudioStudio apiKey={apiKey} locale={locale} droppedFiles={activeTab === 'audio' ? droppedFiles : null} onFilesHandled={handleFilesHandled} onGenerationStart={makeGenerationStartCallback('audio')} onGenerationEnd={makeGenerationEndCallback('audio')} onGenerationComplete={makeSuccessCallback('audio')} onGenerationError={makeErrorCallback('audio')} />
        </StudioPanel>
        <StudioPanel active={activeTab === 'marketing'}>
          <MarketingStudio apiKey={apiKey} locale={locale} droppedFiles={activeTab === 'marketing' ? droppedFiles : null} onFilesHandled={handleFilesHandled} onGenerationStart={makeGenerationStartCallback('marketing')} onGenerationEnd={makeGenerationEndCallback('marketing')} onGenerationComplete={makeSuccessCallback('marketing')} onGenerationError={makeErrorCallback('marketing')} />
        </StudioPanel>
        {activeTab === 'workflows' && (
          <BuiltinWorkflowStudio key={currentUser.id} locale={locale} />
        )}
        <StudioPanel active={activeTab === 'agents'}>
          <AgentStudio apiKey={apiKey} locale={locale} isHeaderVisible={isHeaderVisible} onToggleHeader={setIsHeaderVisible} />
        </StudioPanel>
        <div className={activeTab === 'design-agent' ? "h-full w-full" : "hidden"}>
          {activeTab === 'design-agent' && (
            <DesignAgentStudio
              apiKey={apiKey}
              isHeaderVisible={isHeaderVisible}
              onToggleHeader={setIsHeaderVisible}
              onGenerationStart={makeGenerationStartCallback('design-agent')}
              onGenerationEnd={makeGenerationEndCallback('design-agent')}
              onGenerationComplete={makeSuccessCallback('design-agent')}
              onGenerationError={makeErrorCallback('design-agent')}
            />
          )}
        </div>
        <StudioPanel active={activeTab === 'apps'}>
          <AppsStudio apiKey={apiKey} locale={locale} />
        </StudioPanel>
        <StudioPanel active={activeTab === 'ai-influencer'}>
          <AiInfluencerStudio
            apiKey={apiKey}
            locale={locale}
            onGenerationStart={makeGenerationStartCallback('ai-influencer')}
            onGenerationEnd={makeGenerationEndCallback('ai-influencer')}
            onGenerationComplete={makeSuccessCallback('ai-influencer')}
            onGenerationError={makeErrorCallback('ai-influencer')}
          />
        </StudioPanel>
      </div>
    </div>

      {/* Command palette (Ctrl/Cmd+K) */}
      {commandOpen && (
        <div
          className="fixed inset-0 z-[200] flex items-start justify-center bg-black/70 px-4 pt-[11vh]"
          role="presentation"
          onClick={() => { setCommandOpen(false); setCommandQuery(''); }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={copy.shell.searchTools}
            className="w-full max-w-[540px] overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0c0f11] shadow-[0_30px_90px_rgba(0,0,0,0.7)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="border-b border-[var(--line)] p-2.5">
              <label className="flex h-9 items-center gap-2 rounded-[10px] border border-[var(--line)] bg-[var(--s2)] px-2.5 text-[var(--ink-3)] focus-within:border-[var(--cyan)]/40">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>
                <input
                  ref={commandInputRef}
                  type="text"
                  value={commandQuery}
                  onChange={(event) => {
                    setCommandQuery(event.target.value);
                    setCommandIndex(0);
                  }}
                  onKeyDown={handleCommandKeyDown}
                  placeholder={copy.shell.searchPlaceholder}
                  aria-label={copy.shell.searchPlaceholder}
                  autoComplete="off"
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--ink-1)] outline-none placeholder:text-[var(--ink-3)]"
                />
                <kbd className="rounded border border-[var(--line-strong)] bg-[var(--s1)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-3)]">Esc</kbd>
              </label>
            </div>
            <div className="max-h-[60vh] overflow-y-auto p-1.5" role="listbox" aria-label={copy.shell.searchPlaceholder}>
              {commandResults.length === 0 ? (
                <p className="px-3 py-5 text-center text-xs text-[var(--ink-3)]">{copy.shell.noSearchResults}</p>
              ) : commandResults.map((tab, index) => {
                const isSelected = index === activeCommandIndex;
                const category = getNavigationCategory(tab.id);
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setCommandIndex(index)}
                    onClick={() => openToolFromCommand(tab.id)}
                    className={`relative flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left text-[12.5px] transition-colors ${isSelected ? 'bg-[var(--s3)] text-[var(--ink-1)]' : 'text-[var(--ink-2)] hover:bg-[var(--s3)] hover:text-[var(--ink-1)]'}`}
                  >
                    <span className="flex-none text-[var(--ink-3)]">{tab.icon}</span>
                    <span className="truncate">{tabLabel(tab.id)}</span>
                    <span className="ml-auto font-mono text-[9px] tracking-[0.05em] text-[var(--ink-3)]">{category ? CATEGORY_TAG[category.id] : ''}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex justify-between gap-2.5 border-t border-[var(--line)] px-3 py-2 font-mono text-[9.5px] tracking-[0.03em] text-[var(--ink-3)]">
              <span>{copy.shell.searchFooter}</span>
            </div>
          </div>
        </div>
      )}

      {/* Global generation activity and notification stack */}
      {(activeGenerations.length > 0 || notifications.length > 0) && (
        <div
          aria-live="polite"
          aria-label={copy.notifications.ariaLabel}
          className="fixed top-12 right-4 z-[200] flex max-h-[calc(100vh-72px)] w-[320px] max-w-[calc(100vw-32px)] flex-col gap-2 overflow-x-hidden overflow-y-auto global-notif-stack pointer-events-none"
          data-testid="global-notification-stack"
        >
          {activeGenerations.map((generation) => (
            <div
              key={generation.tabId}
              role="status"
              data-generation-tab={generation.tabId}
              className="pointer-events-auto flex items-center gap-2.5 rounded-[11px] border border-[var(--line-strong)] border-l-2 border-l-[var(--cyan)] bg-[var(--s2)] px-3 py-2.5 text-[12.5px] text-[var(--ink-1)] shadow-lg"
              data-testid="generation-activity"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--r-md)] border border-[var(--cyan)]/25 bg-[var(--cyan-wash)]">
                <span
                  className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--line-strong)] border-t-[var(--cyan)]"
                  aria-hidden="true"
                />
              </span>
              <p className="min-w-0 flex-1 font-medium leading-5 text-[var(--ink-1)]">
                {generation.label} {copy.notifications.generating}
                {generation.count > 1 ? ` (${generation.count})` : ''}
              </p>
            </div>
          ))}

          {notifications.map((notif) => (
            <div
              key={notif.id}
              role={notif.type === 'error' ? 'alert' : 'status'}
              data-notification-type={notif.type}
              data-notification-tab={notif.tabId}
              className="pointer-events-auto flex items-start gap-2.5 rounded-[11px] border border-[var(--line-strong)] bg-[var(--s2)] px-3 py-2.5 text-[12.5px] text-[var(--ink-1)] shadow-lg"
              style={{
                borderLeft: `2.5px solid ${notif.type === 'success' ? 'var(--cyan)' : 'var(--danger)'}`,
                animation: 'slideInRight 280ms cubic-bezier(0.16,1,0.3,1) forwards',
              }}
            >
              <span
                className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--r-md)] border ${
                  notif.type === 'success'
                    ? 'border-[var(--cyan)]/25 bg-[var(--cyan-wash)] text-[var(--cyan-hi)]'
                    : 'border-[var(--danger)]/30 bg-[var(--danger)]/10 text-[var(--danger)]'
                }`}
              >
                {notif.type === 'success' ? (
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m5 12 4 4L19 6" />
                  </svg>
                ) : (
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 7v6" />
                    <path d="M12 17h.01" />
                  </svg>
                )}
              </span>

              <div className="min-w-0 flex-1">
                <p className="font-medium leading-5 text-[var(--ink-1)]">
                  {notif.label}
                  <span className="font-normal text-[var(--ink-3)]">
                    {' '}
                    {notif.type === 'success' ? copy.notifications.generationComplete : copy.notifications.generationFailed}
                  </span>
                </p>
                {notif.type === 'error' && notif.message && (
                  <p className="mt-0.5 line-clamp-2 text-[11.5px] font-normal leading-4 text-[var(--danger)]" title={typeof notif.message === 'string' ? notif.message : String(notif.message?.message || notif.message)}>
                    {typeof notif.message === 'string' ? notif.message : String(notif.message?.message || notif.message)}
                  </p>
                )}
                {notif.type === 'success' && (
                  <p className="mt-0.5 text-[11.5px] leading-4 text-[var(--ink-3)]">
                    {copy.notifications.resultReady}
                  </p>
                )}
                {notif.type === 'success' && (
                  <button
                    type="button"
                    onClick={() => handleOpenNotification(notif)}
                    className="mt-1 text-[11px] font-semibold text-[var(--cyan-hi)] transition-colors hover:text-[var(--cyan)]"
                    aria-label={copy.notifications.openResult.replace('{label}', notif.label)}
                  >
                    {copy.notifications.open}
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => dismissNotification(notif.id)}
                className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--r-sm)] text-[var(--ink-3)] transition-colors hover:bg-[var(--s3)] hover:text-[var(--ink-1)] focus:outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--cyan-hi)]"
                aria-label={copy.notifications.dismissNotification}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M18 6 6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Keyframe for toast slide-in & scrollbar suppression */}
      <style>{`
        @keyframes slideInRight {
          from { transform: translateX(110%); opacity: 0; }
          to   { transform: translateX(0);    opacity: 1; }
        }
        .global-notif-stack::-webkit-scrollbar {
          display: none;
        }
        .global-notif-stack {
          -ms-overflow-style: none;
          scrollbar-width: none;
        }
      `}</style>

    </div>
  );
}
