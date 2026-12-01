// Links to Google Street View.
//
// Google's terms do not allow Street View images to be drawn on a map that
// is not Google's, so the viewer never shows them. It offers a link in
// Google's documented "Maps URLs" format, which opens Google Maps' own
// Street View at a spot. No key is needed and nothing is sent to Google
// until the link is followed.
// https://developers.google.com/maps/documentation/urls/get-started#street-view-action

/**
 * @param {{lat: number, lon: number, heading?: number|null}} spot `heading`
 *     is the compass direction to face, in degrees clockwise from north
 * @returns {string|null} null when the position is not a place on Earth
 */
export function streetViewUrl({ lat, lon, heading = null }) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90) return null;
  // The map can be scrolled past the date line; bring the longitude back.
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  const params = new URLSearchParams({
    api: '1',
    map_action: 'pano',
    viewpoint: `${lat.toFixed(6)},${wrapped.toFixed(6)}`,
  });
  if (Number.isFinite(heading)) params.set('heading', String(Math.round(((heading % 360) + 360) % 360) % 360));
  // Google's examples write the comma in `viewpoint` as it is.
  return `https://www.google.com/maps/@?${params.toString().replace('%2C', ',')}`;
}
