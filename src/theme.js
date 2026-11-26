// Tema chiaro/scuro: preferenza salvata su questo dispositivo ('light' | 'dark' | 'system').
const KEY = 'librecrm.theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

export const THEMES = { light: 'Chiaro', dark: 'Scuro', system: 'Come il sistema' };
export const getTheme = () => (THEMES[localStorage.getItem(KEY)] ? localStorage.getItem(KEY) : 'light');

function apply() {
  const t = getTheme();
  const dark = t === 'dark' || (t === 'system' && media.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function setTheme(t) {
  localStorage.setItem(KEY, THEMES[t] ? t : 'light');
  apply();
}

media.addEventListener('change', apply);
apply();
