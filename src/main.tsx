import React from 'react';
import ReactDOM from 'react-dom/client';

import App from '@/App';
import { StudioWindowPage } from '@/pages/studio-window-page';
import '@/styles/tokens.css';
import '@/styles/app.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('找不到应用挂载节点 #root');
}

const isStudioWindow =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('window') === 'studio';

ReactDOM.createRoot(container).render(
  <React.StrictMode>
    {isStudioWindow ? <StudioWindowPage /> : <App />}
  </React.StrictMode>,
);
