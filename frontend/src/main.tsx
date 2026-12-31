import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { BuildNotice } from './components/BuildNotice';
import './styles/index.css';
import './styles/workbench.css';
import './styles/workflow.css';
import './styles/inspection.css';
import './styles/refineWorkspace.css';
import './styles/scanLayers.css';
import './styles/caseDetails.css';
import './styles/crownDock.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <BuildNotice />
  </StrictMode>
);
