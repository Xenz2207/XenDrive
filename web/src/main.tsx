import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './drive.css';
import { App } from './App';

const savedTheme = localStorage.getItem('xendrive_theme') || 'light';
document.documentElement.dataset.theme = savedTheme === 'dark' ? 'dark' : 'light';

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
