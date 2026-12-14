import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

registerSW({ immediate: true });

if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/sw-stream.js', { scope: '/pockethost-stream/' })
    .catch(() => {
      // Fallback streaming adapter activates automatically if SW is unavailable
    });
}

createRoot(document.getElementById('root')!).render(<App />);
