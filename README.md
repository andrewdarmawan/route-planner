# Route planner tools

Personal cycling route tools for Firefox. The first tool is a GPX viewer: when a `.gpx` file finishes downloading, it opens on a map with distance, climbing and an elevation profile. No upload and no extra clicks.

Planned next, in this order: a road traffic layer, sakura and autumn colour layers, and the same layers inside Strava's route builder.

## Try it

1. Download or clone this repository.
2. In Firefox, open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on…** and choose `extension/manifest.json`.
4. Download any `.gpx` file. A viewer tab opens when the download finishes.

A temporary add-on is removed when Firefox restarts. See [Keeping it installed](#keeping-it-installed) for a permanent install.

## What the viewer does

- Shows the route on a map with start, finish, direction arrows, distance markers and waypoints.
- Shows distance, climbing, descent and the high point.
- Draws an elevation profile. Move over the profile or the route to read distance, height and gradient at that spot.
- Offers four base maps: three from the Geospatial Information Authority of Japan (pale, standard, aerial photo) and OpenStreetMap.
- Opens files you drop into the window or pick with **Open file**.
- Keeps the last 10 routes so they can be reopened from the toolbar button.
- Has a switch for automatic opening, on the page the toolbar button opens.

## How a download reaches the viewer

Firefox does not let an extension read a downloaded file from disk. So the extension gets the contents another way, depending on how the site offered the file.

| How the site offers the file | How the extension reads it |
| --- | --- |
| A normal link (`https://…/route.gpx`) | It fetches the same address again, with your cookies. |
| Built in the page (`blob:` address), as AI chat apps usually do | A small script on the page notices GPX content at the moment the page prepares the download. |
| A `data:` address | It decodes the address. |
| Anything it cannot read back, such as a link that works once | The viewer opens and asks you to drop the file in. **Show the download in its folder** takes you to it. |

## Privacy

- Route files are stored only in the extension's local storage on your computer.
- The only network requests the viewer makes are for map tiles, to the Geospatial Information Authority of Japan or OpenStreetMap, depending on the base map. Those servers see which area you are looking at.
- Requests for OpenStreetMap tiles carry the header `User-Agent: RoutePlannerTools/<version> (+https://github.com/andrewdarmawan/route-planner)` instead of Firefox's own. OpenStreetMap's [tile usage policy](https://operations.osmfoundation.org/policies/tiles/) asks apps to identify themselves this way, and refuses tiles otherwise. Only the viewer's own requests are changed.
- The extension asks for access to all websites. It needs that to fetch a download again and to notice GPX files built inside a page. The page script wraps one browser function (`URL.createObjectURL`), looks at the first 4 KB of text-like blobs, and passes on a blob only if it is a GPX file. It ignores images, video, audio, fonts, PDFs and archives.

## Keeping it installed

Release Firefox only keeps signed extensions. Either route works:

- **Sign it for yourself (recommended).** Create API credentials at <https://addons.mozilla.org/developers/addon/api/key/>, then run:

  ```sh
  npm install
  WEB_EXT_API_KEY=your-issuer WEB_EXT_API_SECRET=your-secret npm run sign
  ```

  This submits the extension as *unlisted*, so it is signed but never shown on the add-ons site. Open the `.xpi` file it writes to `dist/` in Firefox to install it.

- **Use Firefox Developer Edition.** Set `xpinstall.signatures.required` to `false` in `about:config`, run `npm run build`, and install the zip from `dist/` through `about:addons`.

## Development

```sh
npm install        # also needed before the commands below
npm test           # unit tests for GPX parsing and totals
npm run test:e2e   # loads the extension into Firefox and downloads test files
npm run lint       # checks the extension with Mozilla's web-ext
npm run start      # runs Firefox with the extension loaded and live reload
```

The end-to-end test needs Firefox and geckodriver. Set `FIREFOX_BIN` and `GECKODRIVER` to choose them. It runs headless by default; set `HEADED=1` to watch it, which is also needed where headless Firefox has no WebGL for the map.

MapLibre GL JS is copied into `extension/vendor/` so the extension loads without a build step. After changing its version in `package.json`, run `npm run vendor`.

### Layout

```
extension/
  manifest.json
  background.js          watches downloads and opens the viewer
  content/               the page scripts that notice GPX blobs
  lib/store.js           saved routes and settings
  viewer/                the viewer page: map, totals, profile, GPX parsing
  vendor/maplibre/       MapLibre GL JS (BSD-3-Clause)
test/
  unit/                  Node tests for viewer/gpx.js
  e2e/                   Firefox test and its test website
  fixtures/              sample GPX files
```

## Known limits

- Climbing totals smooth the elevation over 50 m and ignore changes under 2 m, so they will differ a little from Strava and other tools.
- Files without elevation data show no profile yet.
- Private windows are ignored.
- OpenStreetMap asks that its tiles are not downloaded in bulk. The viewer only loads what is on screen, so this is fine for looking at routes.
- Firefox only. The viewer page itself also runs in other browsers, but the download catching relies on Firefox features.
