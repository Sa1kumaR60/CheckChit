const STATIC_ALLOWED_PATHS = new Set([
  '/',
  '/register',
  '/forgot-password',
  '/profile',
  '/member',
  '/admin',
  '/create-chit',
  '/payments',
  '/auctions',
  '/chats',
  '/notifications',
  '/security',
  '/support',
  '/monthly-reports',
]);

const CHIT_DETAIL_PATH_REGEX = /^\/chits\/\d+$/;
const MAX_LABEL_LENGTH = 40;
const MAX_ACTIONS = 4;

function isAllowedRoutePath(path) {
  if (typeof path !== 'string') return false;
  const trimmed = path.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return false;
  if (STATIC_ALLOWED_PATHS.has(trimmed)) return true;
  return CHIT_DETAIL_PATH_REGEX.test(trimmed);
}

const ADMIN_ONLY_PATHS = new Set(['/admin', '/create-chit', '/monthly-reports']);
const MEMBER_ONLY_PATHS = new Set(['/member']);
const NON_SUPPORT_PATHS = new Set([
  '/admin',
  '/create-chit',
  '/monthly-reports',
  '/member',
  '/payments',
  '/auctions',
  '/chats',
]);

function isPathAllowedForRole(path, role) {
  if (!role) return true;
  if (role === 'ADMIN') return !MEMBER_ONLY_PATHS.has(path);
  if (role === 'MEMBER') return !ADMIN_ONLY_PATHS.has(path);
  if (role === 'SUPPORT_ADMIN') return !NON_SUPPORT_PATHS.has(path);
  return true;
}

function sanitizeActions(actions, role = null) {
  if (!Array.isArray(actions)) return [];
  const valid = [];
  const seenPaths = new Set();

  for (const item of actions) {
    if (!item || typeof item !== 'object') continue;
    const type = item.type === undefined ? 'NAVIGATE' : String(item.type).toUpperCase();
    if (type !== 'NAVIGATE') continue;

    const path = typeof item.path === 'string' ? item.path.trim() : '';
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, MAX_LABEL_LENGTH) : '';
    if (!label || !isAllowedRoutePath(path) || !isPathAllowedForRole(path, role) || seenPaths.has(path)) {
      continue;
    }

    seenPaths.add(path);
    valid.push({ type: 'NAVIGATE', label, path });
    if (valid.length >= MAX_ACTIONS) break;
  }

  return valid;
}

module.exports = {
  isAllowedRoutePath,
  sanitizeActions,
  STATIC_ALLOWED_PATHS,
};
