import {createRoot} from 'react-dom/client';
import App from './App';
import {FontSizeProvider} from './context/FontSizeContext';
import {ErrorBoundary} from './components/ErrorBoundary';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary sectionLabel="नेपाली कानुनी पोर्टल">
    <FontSizeProvider>
      <App />
    </FontSizeProvider>
  </ErrorBoundary>
);
