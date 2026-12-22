/**
 * Where the CRM is served from: "" at its own address, "/crm" on the single
 * Focus Realm website. Set at build time with VITE_BASE_PATH (vite.config.ts).
 * In-app links go through the router, which already knows it; anything else
 * that starts with "/" (API calls, downloads, images) goes through here.
 */
export const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export const withBase = (path: string) => (path.startsWith("/") ? `${BASE}${path}` : path);

/** The address to type into a phone, e.g. "crm.example.com" or "example.com/crm". */
export const siteAddress = () => `${window.location.host}${BASE}`;
