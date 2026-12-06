import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller);
  let refreshing = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  const checkSwUpdate = () => {
    if (document.visibilityState !== 'visible') return;
    navigator.serviceWorker
      .getRegistration()
      .then((reg) => {
        if (reg) {
          reg.update().catch(() => {});
        }
      })
      .catch(() => {});
  };

  window.addEventListener('visibilitychange', checkSwUpdate);
  window.addEventListener('pageshow', checkSwUpdate);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
