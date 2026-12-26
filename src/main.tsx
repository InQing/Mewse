import React from 'react';
import ReactDOM from 'react-dom/client';

import App from '@/App';
import { PanelWindowPage } from '@/pages/panel-window-page';
import type { PanelId } from '@/types/ipc';
import '@/styles/tokens.css';
import '@/styles/app.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('找不到应用挂载节点 #root');
}

function resolvePanelWindowParam(): PanelId | null {
  if (typeof window === 'undefined') return null;
  const param = new URLSearchParams(window.location.search).get('window');
  if (param === 'studio' || param === 'journal' || param === 'assistant' || param === 'muse') {
    return param;
  }
  return null;
}

const standalonePanel = resolvePanelWindowParam();

ReactDOM.createRoot(container).render(
  <React.StrictMode>
    {standalonePanel ? <PanelWindowPage panelId={standalonePanel} /> : <App />}
  </React.StrictMode>,
);
