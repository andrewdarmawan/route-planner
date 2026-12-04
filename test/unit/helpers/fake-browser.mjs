// A stand-in for the `browser` extension API, just enough of it to run the
// background script and the storage helpers under Node.
//
// Storage calls resolve a few turns later, as the real ones do, so code that
// reads a value, changes it and writes it back gets the chance to race.

const turn = () => new Promise((resolve) => setImmediate(resolve));
const copy = (value) => (value === undefined ? undefined : structuredClone(value));

function storageArea({ quotaBytes = Infinity, onChange = () => {} } = {}) {
  const data = new Map();
  const size = () => [...data.values()].reduce((sum, v) => sum + JSON.stringify(v).length, 0);
  return {
    data,
    async get(keys) {
      await turn();
      if (keys === null || keys === undefined) return Object.fromEntries([...data].map(([k, v]) => [k, copy(v)]));
      const out = {};
      for (const key of [].concat(keys)) if (data.has(key)) out[key] = copy(data.get(key));
      return out;
    },
    async getKeys() {
      await turn();
      return [...data.keys()];
    },
    async set(items) {
      await turn();
      const before = new Map(data);
      for (const [key, value] of Object.entries(items)) data.set(key, copy(value));
      if (size() > quotaBytes) {
        data.clear();
        for (const [k, v] of before) data.set(k, v);
        throw new Error('QuotaExceededError');
      }
      onChange(Object.fromEntries(Object.entries(items).map(([k, v]) => [k, { oldValue: before.get(k), newValue: v }])));
    },
    async remove(keys) {
      await turn();
      for (const key of [].concat(keys)) data.delete(key);
    },
  };
}

function event() {
  const listeners = [];
  return { listeners, addListener: (fn) => listeners.push(fn) };
}

export const EXTENSION_ID = 'route-planner@test';
export const OWN_ORIGIN = 'moz-extension://0000-test';

/**
 * Install a fake `browser` global and return it with a few test controls.
 * Call before importing any extension module.
 */
export function installFakeBrowser({ sessionQuotaBytes, granted: grantedAtStart = ['downloads', '<all_urls>'] } = {}) {
  const downloads = new Map();
  /** Permissions and origins the browser has granted, as one set of strings. */
  const granted = new Set(grantedAtStart);
  const registered = new Map();
  const wantedOf = ({ permissions = [], origins = [] } = {}) => [...permissions, ...origins];
  const tabs = [];
  const changed = event();
  const notify = (area) => (changes) => {
    for (const fn of changed.listeners) fn(changes, area);
  };
  const fake = {
    storage: {
      local: storageArea({ onChange: notify('local') }),
      session: storageArea({ quotaBytes: sessionQuotaBytes, onChange: notify('session') }),
      onChanged: changed,
    },
    runtime: {
      id: EXTENSION_ID,
      getURL: (path) => `${OWN_ORIGIN}/${path}`,
      getManifest: () => ({ version: '0.0.0' }),
      onMessage: event(),
      onInstalled: event(),
    },
    permissions: {
      async contains(wanted) {
        await turn();
        return wantedOf(wanted).every((p) => granted.has(p) || granted.has('<all_urls>') && /^https?:/.test(p));
      },
      async request(wanted) {
        await turn();
        for (const p of wantedOf(wanted)) granted.add(p);
        for (const fn of fake.permissions.onAdded.listeners) fn(copy(wanted));
        return true;
      },
      async remove(wanted) {
        await turn();
        for (const p of wantedOf(wanted)) granted.delete(p);
        for (const fn of fake.permissions.onRemoved.listeners) fn(copy(wanted));
        return true;
      },
      onAdded: event(),
      onRemoved: event(),
    },
    scripting: {
      async getRegisteredContentScripts({ ids } = {}) {
        await turn();
        return [...registered.values()].filter((s) => !ids || ids.includes(s.id)).map(copy);
      },
      async registerContentScripts(scripts) {
        await turn();
        for (const s of scripts) {
          if (registered.has(s.id)) throw new Error(`Duplicate script id ${s.id}`);
          registered.set(s.id, copy(s));
        }
      },
      async unregisterContentScripts({ ids }) {
        await turn();
        for (const id of ids) registered.delete(id);
      },
    },
    downloads: {
      onChanged: event(),
      async search({ id }) {
        await turn();
        return downloads.has(id) ? [copy(downloads.get(id))] : [];
      },
    },
    tabs: {
      async create(tab) {
        await turn();
        const created = { id: 100 + tabs.length, ...tab };
        tabs.push(created);
        return created;
      },
      async get(id) {
        await turn();
        const tab = tabs.find((t) => t.id === id);
        if (!tab) throw new Error(`No tab with id ${id}`);
        return copy(tab);
      },
      async update(id, changes) {
        await turn();
        const tab = tabs.find((t) => t.id === id);
        if (!tab) throw new Error(`No tab with id ${id}`);
        Object.assign(tab, changes);
        return tab;
      },
      onRemoved: event(),
    },
    webRequest: { onBeforeSendHeaders: event() },
    action: { onClicked: event() },
  };
  globalThis.browser = fake;

  return {
    browser: fake,
    downloads,
    tabs,
    granted,
    registered,
    local: fake.storage.local.data,
    session: fake.storage.session.data,
    reset() {
      fake.storage.local.data.clear();
      fake.storage.session.data.clear();
      downloads.clear();
      tabs.length = 0;
      granted.clear();
      for (const p of grantedAtStart) granted.add(p);
    },
    /**
     * Deliver a message the way the browser would, and return what the page
     * that sent it ends up with: undefined when no listener takes it, or a
     * promise of the answer, opened from its envelope as `ask` in
     * lib/store.js does.
     */
    send(message, sender) {
      let taken = false;
      const envelope = new Promise((resolve) => {
        for (const fn of fake.runtime.onMessage.listeners) {
          // Chrome ignores a returned promise; only `true` keeps the line open.
          if (fn(message, sender, resolve) === true) taken = true;
        }
      });
      if (!taken) return undefined;
      return envelope.then((reply) => {
        if (reply?.ok !== true) throw new Error(reply?.error ?? 'no answer');
        return reply.value;
      });
    },
    /** Report tab `id` as closed. */
    closeTab(id) {
      for (const fn of fake.tabs.onRemoved.listeners) fn(id, {});
    },
    /** Report download `id` as finished to the background script. */
    finishDownload(id) {
      for (const fn of fake.downloads.onChanged.listeners) fn({ id, state: { current: 'complete' } });
    },
  };
}

/** Wait until `check` returns something truthy. */
export async function waitFor(check, { timeoutMs = 3000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
