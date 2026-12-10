/* Colour themes. Keys must match THEMES in server/src/util.js. Colours themselves live in themes.css. */
export const THEMES = [
  { key: 'prowess', name: 'ProwessIQ', desc: 'Navy & orange (default)', sw: ['#17365d', '#f28c28', '#f3f5f9'] },
  { key: 'dark', name: 'Dark', desc: 'Easy on the eyes', sw: ['#0f1623', '#3d6fb0', '#f28c28'] },
  { key: 'ocean', name: 'Ocean', desc: 'Blue & teal', sw: ['#0c4a6e', '#0d9488', '#f0f6f9'] },
  { key: 'forest', name: 'Forest', desc: 'Green', sw: ['#1f4d3a', '#2f9e64', '#f2f6f3'] },
  { key: 'royal', name: 'Royal', desc: 'Purple & rose', sw: ['#3b1f6b', '#db2777', '#f6f3fa'] },
];
const KEYS = THEMES.map((t) => t.key);

/* Apply a theme to the page instantly and remember it in this browser (so the next load starts in the right colours). */
export function applyTheme(key) {
  const k = KEYS.includes(key) ? key : 'prowess';
  if (k === 'prowess') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', k);
  try { localStorage.setItem('diq-theme', k); } catch (e) { /* private mode */ }
  return k;
}
export const effectiveTheme = (user) => (user && user.theme) || (user && user.company_theme) || 'prowess';
