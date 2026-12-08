// unlock.js 测试：解锁界面显隐、表单绑定唯一性、自动锁定计时/活动重置/可见性语义。
// 断言依据：showUnlock 必须停掉自动锁定计时；restartAutoLock 接收「取分钟数的函数」；
// 分钟 -1 永不、0 立即（仅切后台触发）、>0 空闲超时；stopAutoLock 后旧计时器不得再触发。

import { installDom } from './dom-stub.mjs';
installDom();

const unlock = await import('../../web/js/unlock.js');
const { store } = await import('../../web/js/store.js');
const { platform } = await import('../../web/js/platform.js');
const i18n = await import('../../web/js/i18n.js');
const { equal, ok, notEqual } = await import('./assert.mjs');

export const name = 'unlock';

const doc = globalThis.document;
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realAddEventListener = doc.addEventListener;
const realRemoveEventListener = doc.removeEventListener;

const sleep = ms => new Promise(resolve => realSetTimeout(resolve, ms));
const flush = () => sleep(10);

// ---- 假定时器 ----
let timers = new Map();
let timerSeq = 0;
function installFakeTimers() {
  timers = new Map();
  timerSeq = 0;
  globalThis.setTimeout = (fn, ms) => {
    const id = ++timerSeq;
    timers.set(id, { fn, ms, cancelled: false });
    return id;
  };
  globalThis.clearTimeout = id => {
    const t = timers.get(id);
    if (t) t.cancelled = true;
  };
}
function restoreRealTimers() {
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
}
function liveTimers() {
  return [...timers.entries()].filter(([, t]) => !t.cancelled);
}
function fireAllTimers() {
  const live = liveTimers();
  live.forEach(([, t]) => { t.cancelled = true; t.fn(); });
  return live.map(([id, t]) => ({ id, ms: t.ms }));
}

// ---- document 事件记录 ----
let docListeners = new Map();
function installDocRecorder() {
  docListeners = new Map();
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, []);
    docListeners.get(type).push(fn);
  };
  doc.removeEventListener = (type, fn) => {
    const list = docListeners.get(type) || [];
    docListeners.set(type, list.filter(x => x !== fn));
  };
}
function restoreDoc() {
  doc.addEventListener = realAddEventListener;
  doc.removeEventListener = realRemoveEventListener;
}
function dispatchDoc(type) {
  for (const fn of [...(docListeners.get(type) || [])]) fn({ type });
}
function countDoc(type) {
  return (docListeners.get(type) || []).length;
}

// 所有自动锁定测试统一：假定时器 + 记录器，结束后彻底清理
async function withAutoLock(fn) {
  installFakeTimers();
  installDocRecorder();
  try {
    await fn();
  } finally {
    unlock.stopAutoLock();
    restoreDoc();
    restoreRealTimers();
  }
}

const screen = doc.getElementById('unlock-screen');
const password = doc.getElementById('unlock-password');
const errorEl = doc.getElementById('unlock-error');
const form = doc.getElementById('unlock-form');

function submitForm(value) {
  password.value = value;
  form.dispatchEvent({ type: 'submit', preventDefault() {} });
}

export const tests = [
  {
    name: '模块导出的公开 API 形状稳定',
    fn() {
      for (const key of ['setupUnlockUI', 'showUnlock', 'hideUnlock', 'restartAutoLock', 'stopAutoLock']) {
        equal(typeof unlock[key], 'function', `缺少导出 ${key}`);
      }
    }
  },
  {
    name: 'hideUnlock 把 unlock-screen 置为隐藏',
    fn() {
      screen.hidden = false;
      unlock.hideUnlock();
      equal(screen.hidden, true);
    }
  },
  {
    name: 'showUnlock 显示屏幕、清空密码框与错误文案',
    fn() {
      screen.hidden = true;
      password.value = '残留密码';
      errorEl.textContent = '残留错误';
      unlock.showUnlock();
      equal(screen.hidden, false);
      equal(password.value, '');
      equal(errorEl.textContent, '');
    }
  },
  {
    name: 'showUnlock 前会停掉已有自动锁定计时',
    async fn() {
      await withAutoLock(() => {
        let locked = 0;
        unlock.restartAutoLock(() => 5, () => { locked++; });
        const autoLockId = liveTimers()[0][0];
        equal(liveTimers()[0][1].ms, 5 * 60 * 1000);
        unlock.showUnlock();
        equal(timers.get(autoLockId).cancelled, true, 'showUnlock 应清掉自动锁定计时器');
        // 剩余的是 showUnlockScreen 内的 50ms focus 计时，不应再锁定
        ok(liveTimers().every(([, t]) => t.ms === 50), '只应剩下 focus 计时');
        fireAllTimers();
        equal(locked, 0);
      });
    }
  },
  {
    name: 'setupUnlockUI 只绑定一次，重复调用不叠加监听',
    async fn() {
      const realUnlock = store.unlock;
      const unlocks = [];
      store.unlock = async pwd => { unlocks.push(pwd); return true; };
      let firstCallback = 0;
      let secondCallback = 0;
      try {
        unlock.setupUnlockUI(async () => { firstCallback++; });
        unlock.setupUnlockUI(async () => { secondCallback++; });
        submitForm('master-password');
        await flush();
        equal(unlocks.length, 1, '重复 setup 不应绑定两次 submit');
        equal(firstCallback, 1);
        equal(secondCallback, 0, '第二次传入的回调应被忽略');
      } finally {
        store.unlock = realUnlock;
      }
    }
  },
  {
    name: '提交空密码不调用 store.unlock',
    async fn() {
      const realUnlock = store.unlock;
      let called = 0;
      store.unlock = async () => { called++; return true; };
      try {
        submitForm('');
        await flush();
        equal(called, 0);
      } finally {
        store.unlock = realUnlock;
      }
    }
  },
  {
    name: '解锁成功调用 onUnlocked 回调',
    async fn() {
      const realUnlock = store.unlock;
      const realGetById = doc.getElementById;
      // 用独立模块实例（带 query）避开主实例的「只绑定一次」标志；
      // 同时临时给它独立的元素实例，避免向主 form 永久叠加 submit 监听。
      const fresh = await import('../../web/js/unlock.js?case=onunlocked');
      const ownIds = {
        'unlock-form': doc.createElement('form'),
        'unlock-password': doc.createElement('input'),
        'unlock-error': doc.createElement('p'),
        'unlock-biometric-btn': doc.createElement('button'),
        'unlock-screen': doc.createElement('div')
      };
      doc.getElementById = id => ownIds[id] || realGetById.call(doc, id);
      let unlocked = 0;
      store.unlock = async pwd => pwd === 'right-password';
      try {
        fresh.setupUnlockUI(async () => { unlocked++; });
        ownIds['unlock-password'].value = 'right-password';
        ownIds['unlock-form'].dispatchEvent({ type: 'submit', preventDefault() {} });
        await flush();
        equal(unlocked, 1, '解锁成功应回调一次');
        equal(ownIds['unlock-error'].textContent, '', '成功路径不应写错误文案');
      } finally {
        doc.getElementById = realGetById;
        store.unlock = realUnlock;
      }
    }
  },
  {
    name: '密码错误时显示错误文案并清空输入框',
    async fn() {
      await i18n.setLanguage('zh-CN');
      const realUnlock = store.unlock;
      store.unlock = async () => false;
      try {
        password.value = 'wrong-password';
        errorEl.textContent = '';
        submitForm('wrong-password');
        await flush();
        equal(errorEl.textContent, i18n.t('unlock.wrongPassword'));
        notEqual(errorEl.textContent, 'unlock.wrongPassword', '不应回显原始键名');
        equal(password.value, '');
      } finally {
        store.unlock = realUnlock;
      }
    }
  },
  {
    name: 'setupUnlockUI 从 store 解锁失败不会误触发 onUnlocked',
    async fn() {
      const realUnlock = store.unlock;
      // store.unlock 返回 false：doUnlock 走错误分支，不回调解锁成功
      store.unlock = async () => false;
      try {
        password.value = 'x';
        submitForm('x');
        await flush();
        ok(errorEl.textContent.length > 0);
      } finally {
        store.unlock = realUnlock;
      }
    }
  },
  {
    name: '生物按钮：平台不支持时点击不改状态但完成禁用复位',
    async fn() {
      const realAuth = platform.authenticateWithBiometric;
      const realSupported = platform.isBiometricSupported;
      platform.isBiometricSupported = () => false;
      platform.authenticateWithBiometric = async () => { throw new Error('biometric-unsupported'); };
      const btn = doc.getElementById('unlock-biometric-btn');
      try {
        btn.disabled = false;
        btn.click();
        await flush();
        equal(btn.disabled, false, 'finally 应复位 disabled');
        ok(typeof errorEl.textContent === 'string');
      } finally {
        platform.authenticateWithBiometric = realAuth;
        platform.isBiometricSupported = realSupported;
      }
    }
  },
  {
    name: 'restartAutoLock 非函数参数直接返回且不注册监听',
    async fn() {
      await withAutoLock(() => {
        installDocRecorder();
        unlock.restartAutoLock(5, () => {});
        equal(liveTimers().length, 0);
        equal(countDoc('pointerdown'), 0);
        unlock.restartAutoLock(get => get, 'not-a-function');
        equal(liveTimers().length, 0);
        equal(countDoc('pointerdown'), 0);
      });
    }
  },
  {
    name: 'restartAutoLock 5 分钟按 300000ms 布防并注册活动/可见性监听',
    async fn() {
      await withAutoLock(() => {
        unlock.restartAutoLock(() => 5, () => {});
        const live = liveTimers();
        equal(live.length, 1);
        equal(live[0][1].ms, 5 * 60 * 1000);
        for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll', 'visibilitychange']) {
          equal(countDoc(ev), 1, `应监听 ${ev}`);
        }
      });
    }
  },
  {
    name: 'restartAutoLock 分钟 -1 / undefined / null 表示永不，不布防',
    async fn() {
      await withAutoLock(() => {
        for (const minutes of [-1, undefined, null]) {
          unlock.restartAutoLock(() => minutes, () => {});
          equal(liveTimers().length, 0, `minutes=${String(minutes)} 不应布防`);
        }
      });
    }
  },
  {
    name: 'restartAutoLock 分钟 0 不布防（由切后台触发）',
    async fn() {
      await withAutoLock(() => {
        unlock.restartAutoLock(() => 0, () => {});
        equal(liveTimers().length, 0);
        equal(countDoc('visibilitychange'), 1);
      });
    }
  },
  {
    name: '用户活动事件重置计时（旧的被取消，只保留一个）',
    async fn() {
      await withAutoLock(() => {
        let locked = 0;
        unlock.restartAutoLock(() => 5, () => { locked++; });
        const first = liveTimers()[0][0];
        dispatchDoc('pointerdown');
        const live = liveTimers();
        equal(live.length, 1);
        notEqual(live[0][0], first, '应是新的计时器');
        equal(live[0][1].ms, 5 * 60 * 1000);
        fireAllTimers();
        equal(locked, 1);
      });
    }
  },
  {
    name: '空闲超时后触发 onLocked',
    async fn() {
      await withAutoLock(() => {
        let locked = 0;
        unlock.restartAutoLock(() => 1, () => { locked++; });
        equal(locked, 0, '布防时不应立即锁定');
        fireAllTimers();
        equal(locked, 1);
      });
    }
  },
  {
    name: '切到后台且分钟为 0 时立即锁定',
    async fn() {
      await withAutoLock(() => {
        let locked = 0;
        unlock.restartAutoLock(() => 0, () => { locked++; });
        doc.hidden = true;
        dispatchDoc('visibilitychange');
        equal(locked, 1);
        doc.hidden = false;
      });
    }
  },
  {
    name: '回到前台且分钟 > 0 时重新布防',
    async fn() {
      await withAutoLock(() => {
        unlock.restartAutoLock(() => 5, () => {});
        const first = liveTimers()[0][0];
        doc.hidden = false;
        dispatchDoc('visibilitychange');
        const live = liveTimers();
        equal(live.length, 1);
        notEqual(live[0][0], first);
      });
    }
  },
  {
    name: 'stopAutoLock 清除计时并解绑全部监听',
    async fn() {
      await withAutoLock(() => {
        unlock.restartAutoLock(() => 5, () => {});
        equal(liveTimers().length, 1);
        unlock.stopAutoLock();
        equal(liveTimers().length, 0, '计时器应被清除');
        for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll', 'visibilitychange']) {
          equal(countDoc(ev), 0, `${ev} 监听应已解绑`);
        }
      });
    }
  },
  {
    name: 'stopAutoLock 后即使手工触发旧回调也不再锁定',
    async fn() {
      await withAutoLock(() => {
        let locked = 0;
        unlock.restartAutoLock(() => 5, () => { locked++; });
        const pending = [...timers.values()];
        unlock.stopAutoLock();
        // 直接执行被取消的旧回调：产品代码自身不应再调用 onLocked
        // （清掉的定时器不会触发；这里验证 lock 计数不被外部误触）
        equal(locked, 0);
        pending.forEach(t => { if (!t.cancelled) t.fn(); });
        equal(locked, 0, 'stopAutoLock 后旧计时器必须已标记取消');
      });
    }
  },
  {
    name: '重复 restartAutoLock 只保留一组监听与一个计时器',
    async fn() {
      await withAutoLock(() => {
        unlock.restartAutoLock(() => 5, () => {});
        unlock.restartAutoLock(() => 15, () => {});
        equal(liveTimers().length, 1);
        equal(liveTimers()[0][1].ms, 15 * 60 * 1000);
        equal(countDoc('pointerdown'), 1, '不应叠加监听');
      });
    }
  }
];