import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ThemeProvider } from 'next-themes';
import { validateSession } from '@/lib/auth';
import App from './App.tsx';
import './index.css';

// Validate session on app startup
validateSession().catch(console.error);

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element not found');
}

createRoot(rootElement).render(
  <StrictMode>
    {/* UI-5a: default dark (the live-event theme), user-toggleable.
        enableSystem=false keeps the default deterministic — the toggle
        is the only switch. Landing route stays dark regardless (it
        doesn't consume theme tokens). */}
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false}>
      <App />
    </ThemeProvider>
  </StrictMode>
);