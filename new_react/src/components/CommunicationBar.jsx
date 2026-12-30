import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { getRole, getToken } from '../utils/authStorage';
import api from '../api/client';
import { useLanguage } from '../languageContext';

export default function CommunicationBar({ aiOpen = false, onToggleAi }) {
  const { locale, changeLanguage, t } = useLanguage();
  const location = useLocation();
  const [counts, setCounts] = useState({ notifications: 0, chats: 0 });
  const [error, setError] = useState('');
  const [menuPath, setMenuPath] = useState(null);
  const menuOpen = menuPath === location.pathname;
  const authenticated = Boolean(getToken());
  const role = getRole();
  const homeRoute = role === 'ADMIN' ? '/admin' : role === 'SUPPORT_ADMIN' ? '/platform-support' : '/member';
  const canUseChats = role === 'MEMBER' || role === 'ADMIN';
  const showAiTrigger = Boolean(onToggleAi) && location.pathname !== '/support';

  useEffect(() => {
    if (!authenticated) return;
    let active = true;
    const refresh = async () => {
      if (document.hidden) return;
      try {
        const [n, c] = await Promise.all([
          api.get('/notifications/summary'),
          canUseChats ? api.get('/chats') : Promise.resolve({ data: [] }),
        ]);
        if (active) {
          setCounts({
            notifications: n.data.unread,
            chats: c.data.filter((r) => !r.muted).reduce((sum, r) => sum + Number(r.unread), 0),
          });
        }
      } catch {
        /* Each destination displays its own fetch errors. */
      }
    };
    refresh();
    const timer = setInterval(refresh, 10000);
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [authenticated, canUseChats, location.pathname]);

  const aiTriggerButton = showAiTrigger && (
    <button
      type="button"
      className={`comm-ai-btn${aiOpen ? ' is-open' : ''}`}
      onClick={() => {
        onToggleAi();
        setMenuPath(null);
      }}
      aria-expanded={aiOpen}
      aria-label={aiOpen ? t('Close AI Help') : t('Ask AI Help')}
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M12 3l1.9 4.5L18.5 9l-4.6 1.5L12 15l-1.9-4.5L5.5 9l4.6-1.5L12 3z" />
      </svg>
      <span>{aiOpen ? t('Close AI') : t('Ask AI')}</span>
    </button>
  );

  return (
    <aside className="communication-bar" aria-label="Account tools">
      <div className="mobile-account-heading">
        <Link className="mobile-app-name" to={authenticated ? homeRoute : '/'} aria-label="Checkchit home">
          Checkchit<span className="app-name-dot" aria-hidden="true" />
        </Link>
        <div className="mobile-heading-actions">
          {aiTriggerButton}
          <button
            className="account-menu-toggle"
            type="button"
            aria-expanded={menuOpen}
            aria-controls="account-tools-menu"
            onClick={() => setMenuPath(menuOpen ? null : location.pathname)}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <path d={menuOpen ? 'm6 6 12 12M18 6 6 18' : 'M4 6h16M4 12h16M4 18h16'} />
            </svg>
            {menuOpen ? 'Close' : 'Menu'}
            {!menuOpen && counts.notifications + counts.chats > 0 && (
              <span className="comm-count" aria-label="Unread updates">
                {counts.notifications + counts.chats}
              </span>
            )}
          </button>
        </div>
      </div>
      <nav
        id="account-tools-menu"
        className={`account-tools-menu${menuOpen ? ' is-open' : ''}`}
        aria-label="Account navigation"
        onClick={(event) => {
          if (event.target.closest('a')) setMenuPath(null);
        }}
      >
        {authenticated && (
          <>
            <Link to="/notifications">
              {t('Notifications')}
              {counts.notifications > 0 && <span className="comm-count">{counts.notifications}</span>}
            </Link>
            {canUseChats && (
              <Link to="/chats">
                {t('Group chats')}
                {counts.chats > 0 && <span className="comm-count">{counts.chats}</span>}
              </Link>
            )}
            {role === 'SUPPORT_ADMIN' && <Link to="/platform-support">{t('Platform Support Console')}</Link>}
            <Link to="/security">{t('Account security')}</Link>
          </>
        )}
        <Link to="/support">{t('Support')}</Link>
        {aiTriggerButton}
        <label>
          {t('Change language')}{' '}
          <select
            aria-label={t('Change language')}
            value={locale}
            onChange={async (e) => {
              try {
                await changeLanguage(e.target.value);
                setError('');
              } catch {
                setError('Unable to save language.');
              }
            }}
          >
            <option value="en">English</option>
            <option value="te">తెలుగు</option>
            <option value="hi">हिन्दी</option>
          </select>
        </label>
        {error && <span role="alert">{error}</span>}
      </nav>
    </aside>
  );
}
