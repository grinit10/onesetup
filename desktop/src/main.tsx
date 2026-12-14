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
import { startAnalytics } from './posthog';
import './index.css';

// Sync the CSS `data-theme` attribute and native Electron window frame before the first paint.
applyTheme(savedTheme());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

// Once the UI is up, ask the main process whether the user shares usage (on the first launch it shows the question).
void startAnalytics();
