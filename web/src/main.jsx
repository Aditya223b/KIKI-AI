import React from 'react';
import ReactDOM from 'react-dom/client';
import Landing from './Landing.jsx';
import App from './App.jsx';
import AdminApp from './admin/AdminApp.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      {document.querySelector('meta[name=kiki-site]') && window.location.pathname === '/' ? <Landing /> : window.location.pathname.startsWith('/admin') ? <AdminApp /> : <App />}
    </ErrorBoundary>
  </React.StrictMode>,
);
