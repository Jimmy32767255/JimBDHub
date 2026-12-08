// 最小 DOM / 浏览器环境垫片。
//
// 目的：让 web/js 下的浏览器模块能在 Node 中导入并调用其纯逻辑部分，
// 不模拟真实渲染。所有 API 都是“存在且不崩溃”的桩，返回值可预测。
//
// 说明：本文件只服务测试，不进入产品代码。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const WEB_ROOT = path.join(REPO_ROOT, 'web');

class ClassList {
  constructor() { this._s = new Set(); }
  add(...c) { c.forEach(x => this._s.add(x)); }
  remove(...c) { c.forEach(x => this._s.delete(x)); }
  contains(c) { return this._s.has(c); }
  toggle(c, force) {
    const on = force === undefined ? !this._s.has(c) : !!force;
    if (on) this._s.add(c); else this._s.delete(c);
    return on;
  }
  get length() { return this._s.size; }
}

export class StubElement {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.nodeName = this.tagName;
    this.children = [];
    this.childNodes = this.children;
    this.parentElement = null;
    this.parentNode = null;
    this.hidden = false;
    this.style = {
      _props: {},
      setProperty(k, v) { this._props[k] = String(v); },
      getPropertyValue(k) { return this._props[k] || ''; },
      removeProperty(k) { delete this._props[k]; return ''; }
    };
    this.style = new Proxy(this.style, {
      get: (t, k) => (k in t ? t[k] : (typeof k === 'string' ? '' : undefined)),
      set: (t, k, v) => { t[k] = v; return true; }
    });
    this.dataset = {};
    this.classList = new ClassList();
    this._attrs = {};
    this._listeners = {};
    this.textContent = '';
    this.innerHTML = '';
    this.value = '';
    this.checked = false;
  }
  appendChild(c) { this.children.push(c); c.parentElement = this; c.parentNode = this; return c; }
  append(c) { return this.appendChild(c); }
  prepend(c) { this.children.unshift(c); return c; }
  removeChild(c) { this.children = this.children.filter(x => x !== c); return c; }
  remove() { if (this.parentElement) this.parentElement.removeChild(this); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  getElementsByTagName() { return []; }
  addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this._listeners[type] = (this._listeners[type] || []).filter(x => x !== fn); }
  dispatchEvent(ev) { (this._listeners[ev && ev.type] || []).forEach(fn => fn(ev)); return true; }
  click() { this.dispatchEvent({ type: 'click', target: this }); }
  focus() {}
  blur() {}
  select() { this._selected = true; }
  setSelectionRange() {}
  getAttribute(n) { return n in this._attrs ? this._attrs[n] : null; }
  setAttribute(n, v) { this._attrs[n] = String(v); }
  removeAttribute(n) { delete this._attrs[n]; }
  hasAttribute(n) { return n in this._attrs; }
  getBoundingClientRect() { return { width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0 }; }
  getContext() { return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }), fillRect() {} }; }
  setProperty(name, value) { this.style[name] = value; }
  getPropertyValue(name) { return this.style[name] || ''; }
}

function createLocaleFetch() {
  return async function fetchStub(url) {
    const m = String(url).match(/locales\/([^?]+)\?/);
    if (!m) throw new Error('fetch-stub: unsupported url ' + url);
    const lang = m[1];
    const p = path.join(WEB_ROOT, 'locales', lang);
    const text = fs.readFileSync(p, 'utf-8');
    return { ok: true, status: 200, json: async () => JSON.parse(text), text: async () => text };
  };
}

export function installDom() {
  const byId = new Map();
  const created = [];

  const document = {
    body: new StubElement('body'),
    head: new StubElement('head'),
    documentElement: new StubElement('html'),
    createElement: (tag) => { const el = new StubElement(tag); created.push(el); return el; },
    createTextNode: (t) => { const el = new StubElement('#text'); el.textContent = t; return el; },
    getElementById: (id) => {
      if (!byId.has(id)) {
        const el = new StubElement('div');
        el.id = id;
        byId.set(id, el);
      }
      return byId.get(id);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    getElementsByTagName() { return []; }
  };
  document.documentElement.appendChild(document.body);
  document.documentElement.appendChild(document.head);

  const matchMedia = () => ({
    matches: false,
    media: '',
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {}
  });

  const win = {
    document,
    matchMedia,
    addEventListener() {},
    removeEventListener() {},
    open() { return null; },
    location: { hash: '', href: 'http://127.0.0.1/', reload() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval
  };

  const storage = (() => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => { m.set(String(k), String(v)); },
      removeItem: (k) => { m.delete(k); },
      clear: () => m.clear(),
      key: (i) => Array.from(m.keys())[i] ?? null,
      get length() { return m.size; }
    };
  })();

  const define = (name, value) => {
    try {
      Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    } catch {
      globalThis[name] = value;
    }
  };

  define('document', document);
  define('window', win);
  define('navigator', { language: 'zh-CN', languages: ['zh-CN', 'zh'], userAgent: 'node-test' });
  define('localStorage', storage);
  define('sessionStorage', storage);
  define('matchMedia', matchMedia);
  define('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  define('fetch', createLocaleFetch());
  define('Blob', class Blob { constructor(parts = [], opts = {}) { this.parts = parts; this.type = opts.type || ''; } });
  define('FileReader', class FileReader {
    readAsText() { this.result = ''; queueMicrotask(() => this.onload && this.onload({ target: this })); }
    readAsArrayBuffer() { this.result = new ArrayBuffer(0); queueMicrotask(() => this.onload && this.onload({ target: this })); }
  });
  define('Image', class Image {
    set src(v) { this._src = v; queueMicrotask(() => this.onerror && this.onerror(new Error('stub-image'))); }
    get src() { return this._src; }
  });
  define('XMLHttpRequest', class XMLHttpRequest {
    open() {} send() {} setRequestHeader() {}
    addEventListener(t, fn) { if (t === 'load') this._load = fn; }
  });
  define('alert', () => {});
  define('confirm', () => true);
  if (typeof globalThis.crypto === 'undefined') {
    define('crypto', { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); return a; } });
  }

  // 常用固定 id：测试可按需覆盖
  for (const id of [
    'app-dialog', 'app-dialog-message', 'app-dialog-ok', 'app-dialog-cancel',
    'overview-view', 'meds-view', 'records-view', 'settings-view', 'about-view',
    'page-title', 'mood-chart', 'mood-chart-tooltip', 'mood-legend', 'mood-chart-panel',
    'record-form', 'record-id', 'record-time', 'record-value', 'value-out',
    'record-mixed', 'mixed-value-row', 'record-mixed-value', 'mixed-value-out', 'record-note',
    'record-cancel', 'mood-time-normal', 'mood-time-simple-day', 'mood-time-simple-period',
    'record-date', 'record-date-period', 'record-period-group', 'medication-form',
    'med-modal', 'med-form', 'med-modal-title', 'med-id', 'med-name', 'med-category',
    'med-tags', 'med-color', 'med-box', 'med-board', 'med-pills', 'med-unit',
    'mdexport-modal', 'mdexport-count', 'mdexport-total', 'mdexport-cancel', 'mdexport-confirm',
    'contributors-modal', 'contributors-list', 'unlock-screen', 'unlock-password', 'unlock-error',
    'platform-file-input', 'custom-css-style', 'ui-scale-root', 'board-detail-modal',
    'board-detail-tree', 'board-detail-close'
  ]) {
    const el = new StubElement('div');
    el.id = id;
    byId.set(id, el);
  }
  // 常见容器需要可用的 querySelector
  byId.get('app-dialog').querySelector = () => new StubElement('div');

  return { document, window: win, byId, storage, created };
}

export function resetStorage() {
  try { globalThis.localStorage.clear(); } catch { /* ignore */ }
}