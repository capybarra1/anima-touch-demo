(() => {
  const main = document.querySelector('main.demo');
  const gate = document.createElement('section');
  gate.className = 'access-gate';
  gate.innerHTML = `<form id="access-form">
    <h1>Anima <span>触摸演示</span></h1>
    <label for="access-code">访问密码</label>
    <input id="access-code" type="password" required autocomplete="current-password" autocapitalize="none" spellcheck="false">
    <button type="submit">进入演示</button>
    <p role="status" aria-live="polite"></p>
  </form>`;
  document.body.prepend(gate);
  const form = gate.querySelector('form');
  const field = gate.querySelector('input');
  const action = gate.querySelector('button');
  const status = gate.querySelector('[role=status]');
  const utf8 = new TextEncoder();
  const bytes = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
  let mediaKey;
  let config;
  const clips = new Map();

  async function openAsset(id, url, type) {
    if (!mediaKey || !url) throw Error('请先解锁演示');
    const response = await fetch(url);
    if (!response.ok) throw Error('视频加载失败');
    const packed = new Uint8Array(await response.arrayBuffer());
    const data = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: packed.subarray(0, 12), additionalData: utf8.encode(id)
    }, mediaKey, packed.subarray(12));
    return URL.createObjectURL(new Blob([data], {type}));
  }

  function cachedAsset(id, url, type) {
    if (!clips.has(id)) {
      const pending = openAsset(id, url, type).catch(error => {
        if (clips.get(id) === pending) clips.delete(id);
        throw error;
      });
      clips.set(id, pending);
    }
    return clips.get(id);
  }
  let profile = null;
  const source = id => profile ? profile.actions[id]?.url : config?.clips?.[id];
  window.animaHasClip = id => Boolean(mediaKey && source(id));
  window.animaClipURL = id => cachedAsset(profile ? profile.id + '-' + id : id, source(id), 'video/mp4');
  window.animaUseProfile = next => {
    profile = next;
    for (const [id, pending] of clips) {
      if (id.startsWith('ui-')) continue;
      clips.delete(id);
      pending.then(url => URL.revokeObjectURL(url), () => {});
    }
  };
  window.animaAssetURL = id => {
    const asset = config?.assets?.[id];
    return cachedAsset('ui-' + id, asset?.url, asset?.type);
  };

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (action.disabled) return;
    action.disabled = true;
    status.textContent = '正在解锁…';
    try {
      if (!crypto.subtle) throw Error('此浏览器无法解锁，请使用新版浏览器并通过 HTTPS 访问。');
      if (!config) {
        const response = await fetch('access-1124.json?v=22');
        if (!response.ok) throw Error('无法加载演示，请刷新重试。');
        config = await response.json();
      }
      const input = await crypto.subtle.importKey('raw', utf8.encode(field.value.trim()), 'PBKDF2', false, ['deriveKey']);
      const key = await crypto.subtle.deriveKey({
        name: 'PBKDF2', salt: bytes(config.salt), iterations: config.rounds, hash: 'SHA-256'
      }, input, {name: 'AES-GCM', length: 256}, false, ['decrypt']);
      try {
        await crypto.subtle.decrypt({
          name: 'AES-GCM', iv: bytes(config.nonce), additionalData: utf8.encode('access')
        }, key, bytes(config.check));
      } catch {
        status.textContent = '密码不正确，请再试一次。';
        field.select();
        return;
      }
      mediaKey = key;
      field.value = '';
      gate.remove();
      main.hidden = false;
      document.dispatchEvent(new Event('anima-unlocked'));
    } catch (error) {
      status.textContent = error.message || '暂时无法解锁，请重试。';
    } finally {
      action.disabled = false;
    }
  });
})();
