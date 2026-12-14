// Runs in Strava's own page world on its map pages, for the map layers (see
// layers.mjs, which does the rest from the extension's content-script world).
//
// Strava's map pages keep a see-through MapLibre map on top of their own map
// for add-ons, and offer it as window.strava.maps.getMap(). This script puts
// the layers the content script asks for on that map, answers the map's tile
// requests by passing them on to the content script, and says what is under
// the mouse. It fetches nothing itself and reads nothing of Strava's beyond
// the map's position.
//
// The page keeps that map in step with its own camera, but only once the zoom
// has changed, and a step behind on each zoom. Where this script can find the
// page's map engine, it sets the zoom from the engine's own scale instead,
// so the layers sit exactly on Strava's roads from the start.
//
// Messages to and from the content script go through window.postMessage,
// marked with TAG. Nothing in them is secret: the page could see it anyway.

(() => {
  if (window.top !== window || window.__routePlannerLayers) return;
  window.__routePlannerLayers = true;

  const TAG = 'route-planner-layers';
  const PREFIX = 'route-planner-';
  const PROTOCOL = 'routeplanner';
  const EARTH = 40075016.686;

  const post = (message) => window.postMessage({ [TAG]: 'to-extension', ...message }, location.origin);

  // ----------------------------------------------------- what to draw

  /** id -> {spec, rev} */
  const sources = new Map();
  /** Layer definitions, bottom first. */
  let layers = [];
  /** name -> {width, height, data, pixelRatio} */
  const images = new Map();
  /** Layer ids to look in for what is under the mouse. */
  let hitLayers = [];

  /** What has been put on each map: map -> {sources: id -> rev, layers: id -> JSON}. */
  const applied = new WeakMap();

  let map = null;

  function apply() {
    if (!map || !map.getStyle?.()) return;
    let done = applied.get(map);
    if (!done) applied.set(map, (done = { sources: new Map(), layers: new Map() }));
    try {
      for (const [name, image] of images) {
        if (!map.hasImage(name)) {
          map.addImage(name, { width: image.width, height: image.height, data: new Uint8Array(image.data) }, { pixelRatio: image.pixelRatio });
        }
      }
      const style = map.getStyle();
      const wanted = new Map(layers.map((layer) => [layer.id, JSON.stringify(layer)]));
      const removeLayer = (id) => {
        if (map.getLayer(id)) map.removeLayer(id);
        done.layers.delete(id);
      };
      // Layers no longer wanted, or changed, or whose source is about to be replaced.
      for (const { id } of style.layers) {
        if (id.startsWith(PREFIX) && wanted.get(id) !== done.layers.get(id)) removeLayer(id);
      }
      for (const id of Object.keys(style.sources)) {
        if (!id.startsWith(PREFIX)) continue;
        const want = sources.get(id);
        if (want && done.sources.get(id) === want.rev) continue;
        const source = map.getSource(id);
        if (want && source && want.spec.type === 'raster' && source.type === 'raster' && typeof source.setTiles === 'function') {
          source.setTiles(want.spec.tiles);
          done.sources.set(id, want.rev);
          continue;
        }
        if (want && source && want.spec.type === 'geojson' && source.type === 'geojson') {
          source.setData(want.spec.data);
          done.sources.set(id, want.rev);
          continue;
        }
        for (const layer of map.getStyle().layers) if (layer.source === id) removeLayer(layer.id);
        map.removeSource(id);
        done.sources.delete(id);
      }
      for (const [id, { spec, rev }] of sources) {
        if (!map.getSource(id)) {
          map.addSource(id, spec);
          done.sources.set(id, rev);
        }
      }
      for (const layer of layers) {
        if (map.getLayer(layer.id) || !map.getSource(layer.source)) continue;
        map.addLayer(layer);
        done.layers.set(layer.id, wanted.get(layer.id));
      }
      // In the order asked for, on top of anything else on this map.
      const order = map.getStyle().layers.map((l) => l.id).filter((id) => wanted.has(id));
      const target = layers.map((l) => l.id).filter((id) => map.getLayer(id));
      if (order.join('\n') !== target.join('\n')) for (const id of target) map.moveLayer(id);
    } catch (error) {
      console.error('Route planner: could not draw the layers on the map', error);
    }
  }

  // ------------------------------------------------- tiles, through the extension

  const waiting = new Map();
  let nextRequest = 1;
  let protocolOwner = null;

  function addProtocol() {
    const lib = window.mapboxgl;
    if (!lib?.addProtocol || protocolOwner === lib) return;
    try {
      lib.removeProtocol?.(PROTOCOL);
    } catch {
      // There was none.
    }
    lib.addProtocol(PROTOCOL, (request, abort) => {
      const id = nextRequest++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        abort?.signal?.addEventListener('abort', () => {
          if (!waiting.delete(id)) return;
          post({ op: 'cancel', id });
          reject(new DOMException('The tile is no longer needed', 'AbortError'));
        });
        post({ op: 'tile', id, url: request.url });
      });
    });
    protocolOwner = lib;
  }

  // ----------------------------------------------- keeping in step with Strava's map

  /** The page's own map engine, or null where it could not be found. */
  let engine = null;
  let cameraListener = null;

  /** Strava's map engine: an object with getCamera() and addStateListener on its camera, held in a React hook. */
  function findEngine() {
    const rootElement = document.getElementById('__next') ?? document.body;
    const key = Object.keys(rootElement).find((k) => k.startsWith('__reactContainer'));
    let fiber = key ? rootElement[key] : null;
    fiber = fiber?.stateNode?.current ?? fiber;
    const isEngine = (value) => {
      try {
        return Boolean(value && typeof value === 'object' && typeof value.getCamera === 'function' && typeof value.getCamera()?.getScaleMetersPerPixel === 'function');
      } catch {
        return false;
      }
    };
    const stack = [fiber];
    let visited = 0;
    while (stack.length && visited++ < 50000) {
      const f = stack.pop();
      if (!f) continue;
      let hook = f.memoizedState;
      for (let i = 0; hook && typeof hook === 'object' && 'next' in hook && i < 60; i++, hook = hook.next) {
        if (isEngine(hook.memoizedState)) return hook.memoizedState;
      }
      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }
    return null;
  }

  /** The zoom MapLibre needs to match the engine's scale, or null. */
  function engineZoom() {
    try {
      const camera = engine?.getCamera();
      const metersPerPixel = camera?.getScaleMetersPerPixel();
      const latitude = camera?.getTarget()?.lookAtPoint?.latitude;
      if (!(metersPerPixel > 0) || !Number.isFinite(latitude)) return null;
      const zoom = Math.log2((EARTH * Math.cos((latitude * Math.PI) / 180)) / (512 * metersPerPixel));
      if (!Number.isFinite(zoom)) return null;
      // A whole zoom, such as #15 in the page address, comes out a hair above
      // or below it. Kept whole: MapLibre scales dashes by the zoom
      // rounded down, so at 14.99999997 the traffic dots are drawn as for zoom
      // 14 stretched twice, as long dashes, instead of round dots. A 100,000th
      // of a zoom moves nothing on the screen.
      const whole = Math.round(zoom);
      return Math.abs(zoom - whole) < 1e-5 ? whole : zoom;
    } catch {
      return null;
    }
  }

  function follow(target) {
    if (!map) return;
    const zoom = engineZoom();
    const point = target?.lookAtPoint;
    if (zoom === null || !point) return;
    map.jumpTo({ center: [point.longitude, point.latitude], zoom, bearing: target.bearing ?? 0, pitch: target.pitch ?? 0 });
  }

  /** The position in the page address, #zoom/lat/lng, for when the engine cannot be found. */
  function followAddress() {
    const match = /#(\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/.exec(location.hash);
    if (!map || !match || map.__routePlannerMoved) return;
    map.jumpTo({ zoom: Number(match[1]), center: [Number(match[3]), Number(match[2])] });
  }

  function keepInStep() {
    // Whoever moves the map, the zoom comes from the engine's scale.
    if (!map.__routePlannerJump) {
      const jumpTo = map.jumpTo;
      map.__routePlannerJump = jumpTo;
      map.jumpTo = function (options, data) {
        const zoom = engineZoom();
        if (options && 'center' in options) map.__routePlannerMoved = true;
        return jumpTo.call(this, zoom === null || !options ? options : { ...options, zoom }, data);
      };
    }
    engineTries = 0;
    if (attachEngine()) return;
    map.__routePlannerMoved = false;
    followAddress();
  }

  /** Keeps the add-on map on the engine's camera; false when the engine cannot be found (yet). */
  let engineTries = 0;
  function attachEngine() {
    engineTries += 1;
    engine = findEngine();
    const camera = engine?.getCamera();
    if (camera && typeof camera.addStateListener === 'function') {
      cameraListener = {
        // Target and zoom level: 2 | 4.
        stateToObserve: () => 6,
        onViewTypeChanged: () => {},
        onZoomLevelChanged: () => follow(camera.getTarget()),
        onTargetChanged: (target) => follow(target),
      };
      try {
        camera.addStateListener(cameraListener);
        follow(camera.getTarget());
        return true;
      } catch {
        cameraListener = null;
      }
    }
    engine = null;
    return false;
  }

  function letGo(oldMap) {
    try {
      if (cameraListener) engine?.getCamera()?.removeStateListener(cameraListener);
    } catch {
      // The engine has gone with the page.
    }
    cameraListener = null;
    engine = null;
    if (oldMap?.__routePlannerJump) {
      oldMap.jumpTo = oldMap.__routePlannerJump;
      delete oldMap.__routePlannerJump;
    }
  }

  // ------------------------------------------------------------ the map coming and going

  let lastViewSent = null;
  const sendView = () => {
    const zoom = map ? Math.round(map.getZoom() * 10) / 10 : null;
    // The middle of the map, to a tenth of a degree: enough to tell which
    // prefecture is looked at (the autumn colour reports are read by
    // prefecture). The message goes when the zoom or that changes, or when an
    // edge of the view moves a hundredth of a degree (for the wind arrows).
    const centre = map ? map.getCenter() : null;
    const lng = centre ? Math.floor(centre.lng * 10) / 10 + 0.05 : null;
    const lat = centre ? Math.floor(centre.lat * 10) / 10 + 0.05 : null;
    // The edges of the view, to a hundredth of a degree, for the wind arrows.
    let bounds = null;
    try {
      const b = map?.getBounds();
      if (b) bounds = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => Math.round(v * 100) / 100);
    } catch {
      bounds = null;
    }
    const view = `${zoom}/${lng}/${lat}/${bounds}`;
    if (view === lastViewSent) return;
    lastViewSent = view;
    post({ op: 'view', zoom, lng, lat, bounds });
  };
  // Where the map is, exactly, once it stops: the content script draws the
  // flowing wind over it from that. While it moves, the wind is hidden. The
  // page moves this map with a jump for each step of Strava's own camera, so
  // it is "stopped" once no step has come for a moment.
  let moving = false;
  let cameraTimer = null;
  const sendCamera = () => {
    cameraTimer = null;
    moving = false;
    if (!map) return;
    try {
      const centre = map.getCenter();
      const canvas = map.getCanvas();
      post({
        op: 'camera',
        lng: centre.lng,
        lat: centre.lat,
        zoom: map.getZoom(),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
        width: canvas.clientWidth,
        height: canvas.clientHeight,
      });
    } catch {
      // The map has gone with the page.
    }
  };
  const onCamera = () => {
    if (!moving) {
      moving = true;
      post({ op: 'moving' });
    }
    clearTimeout(cameraTimer);
    cameraTimer = setTimeout(sendCamera, 200);
  };

  let viewTimer = null;
  const onMove = () => {
    if (viewTimer) return;
    viewTimer = setTimeout(() => {
      viewTimer = null;
      sendView();
    }, 250);
  };

  function watch() {
    let current = null;
    try {
      current = window.strava?.maps?.getMap?.() ?? null;
    } catch {
      current = null;
    }
    if (current === map) {
      // The engine may turn up after the add-on map: look again for half a minute.
      if (map && !cameraListener && !(engineTries < 40 && attachEngine())) followAddress();
      return;
    }
    const old = map;
    letGo(old);
    old?.off?.('move', onMove);
    old?.off?.('move', onCamera);
    old?.off?.('resize', onCamera);
    try {
      old?.getContainer?.()?.removeAttribute('data-route-planner-map');
    } catch {
      // The old map has gone with the page.
    }
    map = current;
    lastViewSent = undefined;
    if (map) {
      addProtocol();
      keepInStep();
      map.on('move', onMove);
      map.on('move', onCamera);
      map.on('resize', onCamera);
      // For the content script, which draws the flowing wind in it.
      map.getContainer().setAttribute('data-route-planner-map', '');
      apply();
    }
    post({ op: 'map', present: Boolean(map) });
    sendView();
    sendCamera();
  }

  // ----------------------------------------------------------- what is under the mouse

  let hoverFrame = 0;
  let lastHover = '';
  document.addEventListener(
    'mousemove',
    (event) => {
      if (!map || hitLayers.length === 0 || hoverFrame) return;
      const { clientX, clientY } = event;
      // The map itself only: not the Layers panel, nor Strava's own buttons,
      // menus and dialogs over the map (the add-on map lets the mouse through
      // to Strava's map canvas, so that is what the mouse is over on the map).
      const overMap = event.target instanceof HTMLCanvasElement;
      hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0;
        let found = null;
        try {
          const box = map.getContainer().getBoundingClientRect();
          const x = clientX - box.left;
          const y = clientY - box.top;
          const present = hitLayers.filter((id) => map.getLayer(id));
          if (overMap && present.length && x >= 0 && y >= 0 && x <= box.width && y <= box.height) {
            const reach = 5;
            // A few, top first: some may be drawn see-through (seasons spots out
            // of season when zoomed out), and the content script picks.
            const features = map.queryRenderedFeatures(
              [
                [x - reach, y - reach],
                [x + reach, y + reach],
              ],
              { layers: present },
            );
            if (features.length) found = features.slice(0, 8).map((f) => ({ layer: f.layer.id, properties: { ...f.properties } }));
          }
        } catch {
          found = null;
        }
        const key = found ? JSON.stringify(found) : '';
        if (!found && !lastHover) return;
        lastHover = key;
        post({ op: 'hover', x: clientX, y: clientY, features: found });
      });
    },
    { passive: true, capture: true },
  );

  // ------------------------------------------- Alt-click: Street View and Google Maps here

  // A plain click on Strava's map places a route point. A click with Alt
  // (Option on a Mac) held is kept from Strava's map entirely, and the
  // content script offers links for that spot instead.
  const altOnMap = (event) => {
    if (!event.altKey || !map || !(event.target instanceof HTMLCanvasElement)) return false;
    const box = map.getContainer().getBoundingClientRect();
    return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
  };
  // Whether the press under way is kept from Strava. Decided when the button
  // goes down, so a press and its release always go the same way even if Alt
  // is pressed or let go in between: a release Strava never saw would leave
  // its map dragging along with the mouse.
  let keptPress = false;
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'contextmenu']) {
    window.addEventListener(
      type,
      (event) => {
        if (type === 'pointerdown') keptPress = altOnMap(event);
        if (!(keptPress || (type === 'contextmenu' && altOnMap(event)))) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        if (type !== 'click') return;
        const box = map.getContainer().getBoundingClientRect();
        const spot = map.unproject([event.clientX - box.left, event.clientY - box.top]);
        post({ op: 'spot', x: event.clientX, y: event.clientY, lat: spot.lat, lng: spot.lng, zoom: map.getZoom() });
      },
      { capture: true },
    );
  }

  // --------------------------------------------------------- messages from the extension

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.data?.[TAG] !== 'to-page') return;
    const message = event.data;
    switch (message.op) {
      case 'hello':
        post({ op: 'map', present: Boolean(map) });
        lastViewSent = undefined;
        sendView();
        sendCamera();
        break;
      case 'source':
        if (typeof message.id !== 'string' || !message.id.startsWith(PREFIX)) return;
        if (message.spec) sources.set(message.id, { spec: message.spec, rev: message.rev });
        else sources.delete(message.id);
        apply();
        break;
      case 'layers':
        layers = (message.layers ?? []).filter((layer) => typeof layer?.id === 'string' && layer.id.startsWith(PREFIX));
        hitLayers = (message.hit ?? []).filter((id) => typeof id === 'string');
        apply();
        break;
      case 'image':
        images.set(message.name, message.image);
        apply();
        break;
      case 'tile': {
        const pending = waiting.get(message.id);
        if (!pending) return;
        waiting.delete(message.id);
        if (message.error) pending.reject(new Error(message.error));
        else pending.resolve({ data: message.data });
        break;
      }
      default:
    }
  });

  post({ op: 'map', present: false });
  window.addEventListener('strava:route:change', watch);
  setInterval(watch, 700);
  watch();
})();
