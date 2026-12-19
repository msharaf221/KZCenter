import type { Settings } from '../domain/models';

/** The accent the app shipped with before the «استقبال» reskin. */
const LEGACY_DEFAULT_PRIMARY = '#6366f1';

/** Deep green — the brand accent of the reception design. */
export const BRAND_PRIMARY = '#1C5A46';

/**
 * An installation that never picked its own accent still carries the old
 * indigo seed. It should land on the new brand green instead of fighting the
 * paper/green theme; an accent the centre actually chose is left alone.
 */
export function resolvePrimaryColor(color?: string | null): string {
  const value = (color || '').trim();
  if (!value) return BRAND_PRIMARY;
  return value.toLowerCase() === LEGACY_DEFAULT_PRIMARY ? BRAND_PRIMARY : value;
}

export function applyApplicationTheme(settings: Settings): void {
  const html = document.documentElement;
  html.style.setProperty('--primary', resolvePrimaryColor(settings.primaryColor));
  html.classList.remove('font-sm', 'font-md', 'font-lg');
  html.classList.add(`font-${settings.fontSize}`);
  html.classList.toggle('dark', settings.darkMode);
}
