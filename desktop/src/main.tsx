/**
 * Browser-side entry point for the Onesetup Electron renderer.
 *
 * Applies the user's saved color theme before React mounts (so there is no light/dark flash on
 * startup), loads global styles, and renders {@link App} into the `#root` element.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyTheme, savedTheme } from './theme';
import { initPostHog } from './posthog';
import './index.css';

initPostHog();

// Sync the CSS `data-theme` attribute and native Electron window frame before the first paint.
applyTheme(savedTheme());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
