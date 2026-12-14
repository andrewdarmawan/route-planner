// A wind speed band's colour, as a small swatch for the legends.

/** @param {string} color */
export function windSwatch(color) {
  const swatch = document.createElement('i');
  swatch.className = 'wind-swatch';
  swatch.setAttribute('aria-hidden', 'true');
  Object.assign(swatch.style, {
    display: 'inline-block',
    flex: 'none',
    width: '12px',
    height: '12px',
    borderRadius: '3px',
    background: color,
    boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.25)',
  });
  return swatch;
}
