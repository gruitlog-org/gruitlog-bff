// The API routes this front door lets through. Everything goes to
// gruitlog-backend, and only for someone signed in: there is no public route
// under /api. Who may do what is the backend's decision (organizations/auth.ts).
const ROUTES: { pattern: RegExp; from: string; to: string }[] = [
  { pattern: /^\/api\/organizations(\/|$)/, from: '/api/organizations', to: '/organizations' },
];

export function isKnownApiRoute(pathname: string): boolean {
  return ROUTES.some((r) => r.pattern.test(pathname));
}

// The backend's path for this one, or null when it isn't let through.
export function backendPath(pathname: string): string | null {
  const route = ROUTES.find((r) => r.pattern.test(pathname));
  return route ? route.to + pathname.slice(route.from.length) : null;
}
