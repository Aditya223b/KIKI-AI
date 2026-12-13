import React from 'react';
import ReactDOM from 'react-dom/client';
import Landing from './Landing.jsx';
import Checkout from './Checkout.jsx';
import PersonalPlan from './PersonalPlan.jsx';
import Dashboard from './Dashboard.jsx';
import Policies from './Policies.jsx';
import BrowserCall from './BrowserCall.jsx';
import Partner from './Partner.jsx';
import AdminApp from './admin/AdminApp.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import './index.css';

function page(path) {
  const plan = path.match(/^\/u\/([^/]+)(\/pay)?\/?$/);
  if (plan) return plan[2] ? <Checkout token={plan[1]}/> : <PersonalPlan token={plan[1]}/>;
  const partner = path.match(/^\/partner\/([^/]+)\/?$/);
  if (partner) return <Partner code={decodeURIComponent(partner[1])}/>;
  if (/^\/me\/?$/.test(path)) return <Dashboard/>;
  if (/^\/policies\/?$/.test(path)) return <Policies/>;
  if (path === '/call') return <BrowserCall/>;
  if (path.startsWith('/admin')) return <AdminApp/>;
  return <Landing/>;
}

if (['/','/mentor','/mentor/'].includes(location.pathname) && new URLSearchParams(location.search).has('wa'))
  history.replaceState(null, '', '/call' + location.search);
else if (/^\/mentor\/?$/.test(location.pathname)) history.replaceState(null, '', '/' + location.search);

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode><ErrorBoundary>{page(location.pathname)}</ErrorBoundary></React.StrictMode>,
);
