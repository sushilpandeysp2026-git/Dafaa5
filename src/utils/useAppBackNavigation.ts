import { useEffect, useRef, useCallback } from 'react';

export interface UseAppBackNavigationOptions {
  activeTab: string;
  onSwitchTab: (tab: string) => void;

  chatOpen: boolean;
  onCloseChat: () => void;

  externalAiModalOpen: boolean;
  onCloseExternalAiModal: () => void;

  privacyOpen: boolean;
  onClosePrivacy: () => void;

  termsOpen: boolean;
  onCloseTerms: () => void;

  masterHubOpen: boolean;
  onCloseMasterHub: () => void;

  pdfSummaryOpen: boolean;
  onClosePdfSummary: () => void;

  pdfViewerOpen: boolean;
  onClosePdfViewer: () => void;

  activeModalRow: any | null;
  onCloseModalRow: () => void;

  reportToolsOpen?: boolean;
  onCloseReportTools?: () => void;
}

export function useAppBackNavigation({
  activeTab,
  onSwitchTab,
  chatOpen,
  onCloseChat,
  externalAiModalOpen,
  onCloseExternalAiModal,
  privacyOpen,
  onClosePrivacy,
  termsOpen,
  onCloseTerms,
  masterHubOpen,
  onCloseMasterHub,
  pdfSummaryOpen,
  onClosePdfSummary,
  pdfViewerOpen,
  onClosePdfViewer,
  activeModalRow,
  onCloseModalRow,
  reportToolsOpen = false,
  onCloseReportTools,
}: UseAppBackNavigationOptions): {
  notifyUiClose: (layerName: string) => void;
} {
  // Use refs so the popstate listener always has latest state values without tearing
  const chatOpenRef = useRef(chatOpen);
  chatOpenRef.current = chatOpen;

  const externalAiModalOpenRef = useRef(externalAiModalOpen);
  externalAiModalOpenRef.current = externalAiModalOpen;

  const privacyOpenRef = useRef(privacyOpen);
  privacyOpenRef.current = privacyOpen;

  const termsOpenRef = useRef(termsOpen);
  termsOpenRef.current = termsOpen;

  const masterHubOpenRef = useRef(masterHubOpen);
  masterHubOpenRef.current = masterHubOpen;

  const pdfSummaryOpenRef = useRef(pdfSummaryOpen);
  pdfSummaryOpenRef.current = pdfSummaryOpen;

  const pdfViewerOpenRef = useRef(pdfViewerOpen);
  pdfViewerOpenRef.current = pdfViewerOpen;

  const activeModalRowRef = useRef(activeModalRow);
  activeModalRowRef.current = activeModalRow;

  const reportToolsOpenRef = useRef(reportToolsOpen);
  reportToolsOpenRef.current = reportToolsOpen;

  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  // Track tab navigation stack for step-by-step tab back navigation
  const tabHistoryRef = useRef<string[]>([activeTab]);
  const isTabPoppingRef = useRef(false);

  // Flag to ignore popstate when UI (X button / backdrop) triggered window.history.back()
  const ignoreNextPopRef = useRef(false);

  // Double-tap back detector on root
  const lastRootBackTimeRef = useRef(0);

  // 1. Initial history setup on mount so there is always a back buffer in the SPA
  useEffect(() => {
    if (typeof window === 'undefined') return;

    try {
      const currentState = window.history.state;
      if (!currentState || currentState.app !== 'nepal-legal') {
        window.history.replaceState(
          { app: 'nepal-legal', root: true, tab: activeTab },
          ''
        );
        // Push an active entry so the device back button is caught within the app
        window.history.pushState(
          { app: 'nepal-legal', depth: 1, tab: activeTab },
          ''
        );
      }
    } catch {
      // ignore history errors
    }
  }, []);

  // 2. Track tab changes in history
  useEffect(() => {
    if (isTabPoppingRef.current) {
      isTabPoppingRef.current = false;
      return;
    }

    const currentTab = activeTab;
    const historyList = tabHistoryRef.current;
    const lastTab = historyList[historyList.length - 1];

    if (currentTab && currentTab !== lastTab) {
      historyList.push(currentTab);
      // Keep max 20 tab steps
      if (historyList.length > 20) {
        historyList.shift();
      }
      try {
        window.history.pushState(
          { app: 'nepal-legal', tab: currentTab },
          ''
        );
      } catch {
        // ignore
      }
    }
  }, [activeTab]);

  // 3. Track Modal Open transitions and push history layer
  const prevLayersRef = useRef<{
    chat: boolean;
    extAi: boolean;
    privacy: boolean;
    terms: boolean;
    masterHub: boolean;
    pdfSummary: boolean;
    pdfViewer: boolean;
    modalRow: boolean;
    reportTools: boolean;
  }>({
    chat: false,
    extAi: false,
    privacy: false,
    terms: false,
    masterHub: false,
    pdfSummary: false,
    pdfViewer: false,
    modalRow: false,
    reportTools: false,
  });

  useEffect(() => {
    const prev = prevLayersRef.current;
    const rowOpen = Boolean(activeModalRow);

    let openedLayer: string | null = null;
    if (chatOpen && !prev.chat) openedLayer = 'chat';
    else if (reportToolsOpen && !prev.reportTools) openedLayer = 'report-tools';
    else if (externalAiModalOpen && !prev.extAi) openedLayer = 'ext-ai';
    else if (privacyOpen && !prev.privacy) openedLayer = 'privacy';
    else if (termsOpen && !prev.terms) openedLayer = 'terms';
    else if (masterHubOpen && !prev.masterHub) openedLayer = 'master-hub';
    else if (pdfSummaryOpen && !prev.pdfSummary) openedLayer = 'pdf-summary';
    else if (pdfViewerOpen && !prev.pdfViewer) openedLayer = 'pdf-viewer';
    else if (rowOpen && !prev.modalRow) openedLayer = 'modal-row';

    if (openedLayer && typeof window !== 'undefined') {
      try {
        window.history.pushState(
          { app: 'nepal-legal', layer: openedLayer },
          ''
        );
      } catch {
        // ignore
      }
    }

    prevLayersRef.current = {
      chat: chatOpen,
      extAi: externalAiModalOpen,
      privacy: privacyOpen,
      terms: termsOpen,
      masterHub: masterHubOpen,
      pdfSummary: pdfSummaryOpen,
      pdfViewer: pdfViewerOpen,
      modalRow: rowOpen,
      reportTools: reportToolsOpen,
    };
  }, [
    chatOpen,
    reportToolsOpen,
    externalAiModalOpen,
    privacyOpen,
    termsOpen,
    masterHubOpen,
    pdfSummaryOpen,
    pdfViewerOpen,
    activeModalRow,
  ]);

  // 4. Global popstate listener for device / browser Back button
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handlePopState = (event: PopStateEvent) => {
      // If UI close button previously called window.history.back(), skip this pop
      if (ignoreNextPopRef.current) {
        ignoreNextPopRef.current = false;
        return;
      }

      // Check what is currently open in reverse z-index priority (top-most layer closes first):
      if (chatOpenRef.current) {
        onCloseChat();
        return;
      }

      if (reportToolsOpenRef.current && onCloseReportTools) {
        onCloseReportTools();
        return;
      }

      if (externalAiModalOpenRef.current) {
        onCloseExternalAiModal();
        return;
      }

      if (privacyOpenRef.current) {
        onClosePrivacy();
        return;
      }

      if (termsOpenRef.current) {
        onCloseTerms();
        return;
      }

      if (masterHubOpenRef.current) {
        onCloseMasterHub();
        return;
      }

      // If both summary and PDF viewer are open, close summary first, keeping PDF viewer open
      if (pdfSummaryOpenRef.current) {
        onClosePdfSummary();
        return;
      }

      if (pdfViewerOpenRef.current) {
        onClosePdfViewer();
        return;
      }

      if (activeModalRowRef.current) {
        onCloseModalRow();
        return;
      }

      // If no modals are open, check if we have a previous tab in history
      const tabHistory = tabHistoryRef.current;
      if (tabHistory.length > 1) {
        tabHistory.pop(); // remove current tab
        const prevTab = tabHistory[tabHistory.length - 1];
        if (prevTab && prevTab !== activeTabRef.current) {
          isTabPoppingRef.current = true;
          onSwitchTab(prevTab);
          return;
        }
      }

      // If at root / initial view with no modals:
      // Prevent browser from dumping user out of the app!
      const now = Date.now();
      if (now - lastRootBackTimeRef.current > 2000) {
        lastRootBackTimeRef.current = now;
        // Re-push an active state so subsequent back taps remain trapped in the app
        try {
          window.history.pushState(
            { app: 'nepal-legal', root: true, tab: activeTabRef.current },
            ''
          );
        } catch {
          // ignore
        }
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [
    onCloseChat,
    onCloseReportTools,
    onCloseExternalAiModal,
    onClosePrivacy,
    onCloseTerms,
    onCloseMasterHub,
    onClosePdfSummary,
    onClosePdfViewer,
    onCloseModalRow,
    onSwitchTab,
  ]);

  // Method called when UI close button (e.g., "X", Cancel, or click outside) closes a modal
  const notifyUiClose = useCallback((_layerName: string) => {
    if (typeof window !== 'undefined') {
      try {
        const state = window.history.state;
        if (state && state.layer) {
          ignoreNextPopRef.current = true;
          window.history.back();
        }
      } catch {
        // ignore
      }
    }
  }, []);

  return { notifyUiClose };
}
