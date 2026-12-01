// Small page helpers shared by the viewer's modules.

export const $ = (id) => document.getElementById(id);

/** Make an element with a class and text. Text is never treated as HTML. */
export function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** A setting kept between visits. Private windows may refuse storage. */
export const setting = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch {
      // The choice still applies to this visit.
    }
  },
};

/**
 * Show or hide one section of the legend card. The card itself shows while
 * any of its sections does.
 */
export function showLegendSection(id, visible) {
  $(id).hidden = !visible;
  const card = $('legend');
  card.hidden = [...card.querySelectorAll(':scope > section')].every((section) => section.hidden);
}
