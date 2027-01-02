import './components/desktopCompanion/desktopCompanion.css';

import React from 'react';
import ReactDOM from 'react-dom/client';

import CompanionScreenshot from './components/desktopCompanion/CompanionScreenshot';
import ScreenshotEditor from './components/screenshot/ScreenshotEditor';

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode>
  {new URLSearchParams(location.search).has('editor') ? <ScreenshotEditor /> : <CompanionScreenshot />}
</React.StrictMode>);
