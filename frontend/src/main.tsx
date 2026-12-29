import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/index.css';
import './styles/workbench.css';
import './styles/workflow.css';
import './styles/inspection.css';
import './styles/refineWorkspace.css';
import './styles/scanLayers.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
