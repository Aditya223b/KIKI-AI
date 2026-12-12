import React from 'react';
import ReactDOM from 'react-dom/client';
import Landing from './Landing.jsx';
import Checkout from './Checkout.jsx';
import PersonalPlan from './PersonalPlan.jsx';
import Mentor from './Mentor.jsx';
import Partner from './Partner.jsx';
import App from './App.jsx';
import AdminApp from './admin/AdminApp.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import './index.css';

if(location.pathname==='/' && new URLSearchParams(location.search).has('src')) history.replaceState(null,'','/mentor'+location.search);
ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      {/^\/u\/[^/]+\/pay\/?$/.test(location.pathname) ? <Checkout token={location.pathname.split('/')[2]}/> : location.pathname.startsWith('/u/') ? <PersonalPlan token={location.pathname.slice(3)}/> : /^\/partner\/[^/]+\/?$/.test(location.pathname) ? <Partner code={decodeURIComponent(location.pathname.split('/')[2])}/> : window.location.pathname==='/mentor' ? <Mentor/> : document.querySelector('meta[name=kiki-site]') && window.location.pathname === '/' ? <Landing /> : window.location.pathname.startsWith('/admin') ? <AdminApp /> : <App />}
    </ErrorBoundary>
  </React.StrictMode>,
);
