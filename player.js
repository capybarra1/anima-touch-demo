document.addEventListener('anima-unlocked', () => {
  document.querySelector('main.demo').hidden = false;
  const stage = document.querySelector('.stage');
  // Keep every Figma coordinate and asset dimension intact at any screen size.
  const fitArtboard = () => stage.style.setProperty('--artboard-scale', stage.getBoundingClientRect().width / 2560);
  new ResizeObserver(fitArtboard).observe(stage);
  fitArtboard();

  const slot = document.querySelector('.screen-slot');
  new ResizeObserver(() => {
    stage.style.width = Math.max(0, Math.min(slot.clientWidth, slot.clientHeight * 1.6)) + 'px';
  }).observe(slot);

  const decks = [document.querySelector('#idle'), document.querySelector('#feedback')];
  const selector = document.querySelector('#clip-selector');
  const resume = document.querySelector('.resume');
  const status = document.querySelector('#status');
  const alertButton = document.querySelector('#trigger-alert');
  const touchHint = document.querySelector('#touch-hint');
  const headButton = document.querySelector('[data-touch="head"]');
  const bellyButton = document.querySelector('[data-touch="belly"]');
  const poseNames = ['', 'stand', 'sit', 'prone', 'sleep'];
  const labels = Object.fromEntries(Array.from(selector.options, option => [option.value, option.dataset.label || option.text]));
  // Actual first/last frames. The exported A6 finishes lying down.
  const endpoints = {
    A1: '41', A2: '11', A3: '22', A4: '33', A5: '11', A6: '13',
    A7: '33', A8: '44', A9: '33', A10: '22', A11: '11', A12: '22',
    'A13-a1': '11', 'A13-b1': '22', 'A13-c1': '33', 'A13-d1': '44',
    'A14-a1': '33', 'A14-b1': '44',
  };
  const head = { 1: 'A13-a1', 2: 'A13-b1', 3: 'A13-c1', 4: 'A13-d1' };
  const belly = { 3: 'A14-a1', 4: 'A14-b1' };
  const touchClips = new Set([...Object.values(head), ...Object.values(belly)]);
  // Input permissions belong to the playing action, even when another clip has the same pose.
  const acceptsHead = new Set(['A2','A3','A4','A7','A8','A9','A10']);
  const acceptsBelly = new Set(['A4','A7','A9']);
  const acceptsAlert = id => Boolean(id) && !touchClips.has(id) && id !== 'A1' && id !== 'A12' && id !== 'A0';
  const naturalActions = ['A2','A3','A4','A5','A6','A7','A8','A9','A10','A11'];
  const minimumSeconds = { A3: 20, A4: 20, A8: 30 };
  const oneShotPreviews = new Set(['A1','A6','A11']);
  const cannotLeadToSleep = new Set(['A1','A2','A5','A6','A11']);
  const responseDecks = new Map();
  for (const id of [...touchClips, 'A12']) {
    const deck = decks[0].cloneNode(false);
    deck.id = 'response-' + id;
    deck.style.opacity = '0';
    decks[0].before(deck);
    responseDecks.set(id, deck);
  }
  const allDecks = [...decks, ...responseDecks.values()];
  let current = null;
  let visible = null;
  let loading = null;
  let generation = 0;
  let retry = null;
  let preview = '';
  let upcoming = [];
  let bag = [];
  let lastNatural = '';
  let lastAction = '';
  let previewWaypoint = '';
  let feedbackLocked = false;

  function posesOf(id) {
    const pair = endpoints[id] || id.slice(1);
    return [Number(pair[0]), Number(pair[1])];
  }

  function shuffled(actions) {
    const result = [...actions];
    for (let i = result.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  function mayFollow(previous, id) {
    if (id === 'A0' || id === 'A1') return false;
    if (!previous) return true;
    if (id === 'A8' && cannotLeadToSleep.has(previous)) return false;
    if (id === previous && oneShotPreviews.has(id)) return false;
    return posesOf(previous)[1] !== 1 || posesOf(id)[0] !== 4;
  }

  function drawNatural(previous) {
    if (!bag.length) bag = shuffled(naturalActions);
    // Keep at least one eligible predecessor for A8 until it has been drawn.
    // This lets each shuffled pass visit all ten actions without a forbidden
    // join at the tail of the bag or an immediate duplicate at its boundary.
    const index = bag.findIndex(id => id !== lastNatural && mayFollow(previous, id) && (
      id === 'A8' || !bag.includes('A8') || !cannotLeadToSleep.has(id) ||
      bag.some(other => other !== 'A8' && !cannotLeadToSleep.has(other))
    ));
    if (index < 0) {
      // An insertion may have changed the available predecessor since prefetch.
      // A prone base action makes the deferred bag entry reachable again.
      return 'A7';
    }
    lastNatural = bag.splice(index, 1)[0];
    return lastNatural;
  }

  function plannedStep(from) {
    if (!preview) {
      if (!upcoming.length) upcoming.push({id: drawNatural(lastAction), first: true});
      else if (from && !mayFollow(lastAction, upcoming[0].id)) {
        upcoming.unshift({id: drawNatural(lastAction), first: true});
      }
    }
    // A stand-to-sleep path requires an actual intermediate base action.
    // This also applies when returning to a manually selected F4 clip.
    if (preview && from && !previewWaypoint &&
        (!mayFollow(lastAction, preview) || (from === 1 && posesOf(preview)[0] === 4))) {
      previewWaypoint = 'A7';
    }
    const id = previewWaypoint || preview || upcoming[0].id;
    const [to] = posesOf(id);
    if (from && from !== to) return {id: 'B' + from + to, reason: 'ambient'};
    const reason = previewWaypoint ? 'ambient' : preview ? 'preview' : id === 'A6' ? 'action' : 'ambient';
    return {id, reason, consumes: !preview, waypoint: Boolean(previewWaypoint)};
  }

  function consumeNatural(id, duration) {
    const entry = upcoming.shift();
    if (!entry.first || !minimumSeconds[id]) return;
    // Encoders round the nominal 5/10 s lengths to a neighboring video frame.
    const copies = Math.ceil(minimumSeconds[id] / Math.max(1, Math.round(duration)));
    for (let i = 1; i < copies; i++) upcoming.unshift({id, first: false});
  }

  function reactionFor(id, part) {
    if (!id) return null;
    const [pose] = posesOf(id);
    let clip = null;
    if (part === 'head' && acceptsHead.has(id)) clip = head[pose];
    if (part === 'belly' && acceptsBelly.has(id)) clip = belly[pose];
    return clip && window.animaHasClip(clip) ? clip : null;
  }

  function updateInputs(id, lock = false) {
    feedbackLocked = lock;
    selector.disabled = lock;
    if (alertButton) {
      alertButton.disabled = lock;
      alertButton.setAttribute('aria-disabled', String(lock || !acceptsAlert(id)));
    }
    const canHead = !lock && Boolean(reactionFor(id, 'head'));
    const canBelly = !lock && Boolean(reactionFor(id, 'belly'));
    headButton.setAttribute('aria-disabled', String(!canHead));
    bellyButton.setAttribute('aria-disabled', String(!canBelly));
    if (touchHint) touchHint.textContent = lock ? '互动反馈中' : !id ? '' :
      canHead && canBelly ? '可摸头和肚子' : canHead ? '可摸头' : canBelly ? '可摸肚子' : '当前动作不响应触摸';
  }

  function setPhase(phase, text) {
    stage.dataset.phase = phase;
    status.textContent = text;
    resume.hidden = phase !== 'blocked' && phase !== 'error';
    resume.textContent = phase === 'error' ? '重试播放' : '点一下开始播放';
  }

  function updatePose() {
    if (!visible || !current) return;
    const atEndPose = visible.duration > 0 && visible.currentTime >= visible.duration / 2;
    stage.dataset.pose = poseNames[atEndPose ? current.end : current.start];
  }

  function standby() {
    return visible === decks[0] ? decks[1] : decks[0];
  }

  // A ready response retains its own first frame. Loading a natural successor
  // cannot evict a head, belly or vehicle response from either playback deck.
  const assets = new WeakMap();
  function prepare(deck, id) {
    const previous = assets.get(deck);
    if (previous?.id === id && !deck.error) return previous.ready;
    const asset = {id};
    assets.set(deck, asset);
    asset.ready = window.animaClipURL(id).then(url => {
      if (assets.get(deck) !== asset) return;
      if (deck.src !== url || deck.error) {
        deck.src = url;
        deck.load();
      }
    }).catch(error => {
      if (assets.get(deck) === asset) assets.delete(deck);
      throw error;
    });
    return asset.ready;
  }

  async function warmResponse(id) {
    const deck = responseDecks.get(id);
    await prepare(deck, id);
    if (deck.readyState >= 2) return;
    await new Promise(resolve => {
      // Data Saver or iOS can defer background decoding until play() is called.
      // In that case the local blob is already attached and needs no network.
      const finish = () => {
        clearTimeout(timer);
        deck.removeEventListener('loadeddata', finish);
        deck.removeEventListener('error', finish);
        resolve();
      };
      const timer = setTimeout(finish, 800);
      deck.addEventListener('loadeddata', finish);
      deck.addEventListener('error', finish);
    });
  }

  function warmResponses(id) {
    const options = [reactionFor(id, 'head'), reactionFor(id, 'belly')];
    if (acceptsAlert(id)) options.push('A12');
    return Promise.allSettled([...new Set(options.filter(Boolean))].map(warmResponse));
  }

  function preloadNext(from) {
    const {id} = plannedStep(from);
    const deck = responseDecks.get(id) || standby();
    if (deck !== visible) prepare(deck, id).catch(() => {});
    warmResponses(id).catch(() => {});
  }

  function present(step, target) {
    const prior = visible;
    if (prior && prior !== target) {
      prior.pause();
      prior.style.opacity = '0';
      if (responseDecks.has(current?.id) && !prior.error) prior.currentTime = 0;
    }
    target.style.opacity = '1';
    visible = target;
    const [start, end] = posesOf(step.id);
    current = {...step, start, end};
    loading = null;
    if (!step.id.startsWith('B')) lastAction = step.id;
    if (step.consumes) consumeNatural(step.id, target.duration);
    if (step.waypoint) previewWaypoint = '';
    if (step.reason === 'preview' && (oneShotPreviews.has(step.id) || touchClips.has(step.id))) {
      preview = '';
      selector.value = '';
    }
    stage.dataset.clip = target.id;
    stage.dataset.action = step.id;
    updatePose();
    const phase = step.reason === 'touch' || step.reason === 'alert' ? 'feedback' :
      step.reason === 'preview' ? 'preview' : start !== end ? 'transition' : 'idle';
    setPhase(phase, labels[step.id]);
    updateInputs(step.id, touchClips.has(step.id));
    document.dispatchEvent(new CustomEvent('anima-play', {
      detail: {id: step.id, reason: step.reason, pose: poseNames[start], startPose: start, endPose: end}
    }));
    preloadNext(end);
  }

  async function play(step) {
    const version = ++generation;
    const target = responseDecks.get(step.id) || standby();
    // Claim the input before the first await so a second event cannot replace a cold response.
    if (touchClips.has(step.id)) updateInputs(step.id, true);
    if (loading && loading !== target && loading !== visible) loading.pause();
    loading = target;
    retry = null;
    try {
      // Before showing an interruptible action, decrypt and attach all of its
      // eligible inputs. A real input then needs neither a network request nor
      // a pose bridge, and the current clip's remaining duration is irrelevant.
      if (step.reason !== 'touch' && step.reason !== 'alert') {
        await Promise.all([prepare(target, step.id), warmResponses(step.id)]);
      } else if (assets.get(target)?.id !== step.id || !target.src || target.error) {
        await prepare(target, step.id);
      }
      if (version !== generation) return;
      if (target.currentTime !== 0) target.currentTime = 0;
      const playing = target.play();
      // A prefetched, decoded response can be displayed in the input event
      // itself. Some browsers still need a first-frame decode for a cold clip.
      const immediate = (step.reason === 'touch' || step.reason === 'alert') &&
        target.readyState >= 2 && !target.seeking;
      if (immediate) present(step, target);
      await playing;
      if (version !== generation) return;
      if (!immediate) present(step, target);
    } catch (error) {
      if (version !== generation) return;
      loading = null;
      updateInputs(current?.id);
      retry = () => play(step);
      if (error.name === 'NotAllowedError') setPhase('blocked', '点一下开始播放');
      else setPhase('error', '视频暂时无法播放，请重试');
    }
  }

  function resetPlayback(id) {
    ++generation;
    for (const deck of allDecks) {
      deck.pause();
      deck.style.opacity = '0';
      if (deck.readyState >= 1 && deck.currentTime !== 0 && !deck.error) deck.currentTime = 0;
    }
    preview = id;
    previewWaypoint = '';
    lastAction = '';
    updateInputs(null);
    // A manually previewed response plays once, then returns to a compatible base action.
    const idleByPose = ['', 'A2', 'A3', 'A4', 'A8'];
    const opener = touchClips.has(id) ? idleByPose[posesOf(id)[1]] : 'A3';
    bag = shuffled(naturalActions.filter(action => action !== opener));
    lastNatural = opener;
    upcoming = [{id: opener, first: true}];
    current = visible = loading = null;
    delete stage.dataset.action;
    stage.dataset.pose = poseNames[posesOf(id || 'A3')[0]];
    setPhase('loading', '正在加载视频…');
    void play(plannedStep());
  }

  function vehicleEvent() {
    if (feedbackLocked) return;
    if (loading === responseDecks.get('A12') || !acceptsAlert(current?.id)) {
      if (current) status.textContent = labels[current.id] + ' · 当前动作不响应车辆事件';
      return;
    }
    void play({id: 'A12', reason: 'alert'});
  }

  selector.addEventListener('change', () => {
    if (feedbackLocked) {
      selector.value = preview;
      return;
    }
    stopSound();
    if (selector.value === 'A12') {
      selector.value = preview;
      vehicleEvent();
      return;
    }
    resetPlayback(selector.value);
  });
  alertButton?.addEventListener('click', vehicleEvent);
  window.addEventListener('anima:signal', event => {
    if (event.detail?.action === 'A12') vehicleEvent();
  });

  stage.addEventListener('click', event => {
    if (event.target.closest('.resume, .pet-effect-replay')) return;
    const hotspot = event.target.closest('[data-touch]');
    const part = window.animaHitPart ? window.animaHitPart(event) : hotspot?.dataset.touch || 'background';
    const box = stage.getBoundingClientRect();
    const buttonBox = hotspot?.getBoundingClientRect();
    const keyboard = event.detail === 0 && buttonBox;
    const px = keyboard ? buttonBox.x + buttonBox.width / 2 : event.clientX;
    const py = keyboard ? buttonBox.y + buttonBox.height / 2 : event.clientY;
    document.dispatchEvent(new CustomEvent('anima-touch', {
      detail: {part, target: part, pose: stage.dataset.pose,
        x: (px - box.x) / box.width * 100, y: (py - box.y) / box.height * 100}
    }));
    if (feedbackLocked || part === 'background' || loading === responseDecks.get('A12')) return;
    const id = current && reactionFor(current.id, part);
    if (id) {
      void play({id, reason: 'touch'});
      void touchSound();
    }
  });

  for (const deck of allDecks) {
    deck.muted = true;
    deck.loop = false;
    deck.addEventListener('timeupdate', () => { if (deck === visible) updatePose(); });
    deck.addEventListener('ended', () => {
      if (deck === visible && !loading && current && deck.ended) void play(plannedStep(current.end));
    });
    deck.addEventListener('error', () => {
      if (deck !== visible || !current || loading) return;
      updateInputs(null);
      retry = () => play({...current, consumes: false});
      setPhase('error', '视频暂时无法播放，请重试');
    });
  }

  resume.addEventListener('click', () => {
    if (retry) {
      setPhase('loading', '正在加载视频…');
      void retry();
    }
  });

  // One short, softly decaying tap, generated locally without audio downloads.
  let audioContext;
  let soundNodes = [];
  let soundVersion = 0;
  function stopSound() {
    ++soundVersion;
    for (const node of soundNodes) { try { node.stop(); } catch {} }
    soundNodes = [];
  }
  function prepareAudio() {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (Audio && !audioContext) {
      try { audioContext = new Audio(); } catch { /* Optional audio output. */ }
    }
  }

  async function touchSound() {
    stopSound();
    const version = soundVersion;
    try {
      prepareAudio();
      if (!audioContext) return;
      await audioContext.resume();
      if (version !== soundVersion) return;
      {
        const t = audioContext.currentTime;
        const tone = audioContext.createOscillator();
        const gain = audioContext.createGain();
        tone.type = 'sine';
        tone.frequency.setValueAtTime(420, t);
        tone.frequency.exponentialRampToValueAtTime(180, t + .035);
        gain.gain.setValueAtTime(.0001, t);
        gain.gain.exponentialRampToValueAtTime(.18, t + .003);
        gain.gain.exponentialRampToValueAtTime(.0001, t + .04);
        tone.connect(gain).connect(audioContext.destination);
        tone.onended = () => { tone.disconnect(); gain.disconnect(); };
        tone.start(t); tone.stop(t + .045);
        soundNodes.push(tone);
      }
    } catch { /* Playback remains usable when audio is unavailable. */ }
  }

  const presentation = document.querySelector('#presentation');
  let presenting = false;
  const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;
  function presentationState(on) {
    presenting = on;
    document.documentElement.classList.toggle('presenting', on);
    presentation.textContent = on ? '退出演示' : '进入演示';
    presentation.setAttribute('aria-pressed', String(on));
  }
  presentation.addEventListener('click', async () => {
    if (presenting) {
      presentationState(false);
      stopSound();
      if (fullscreenElement()) {
        try { await (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch {}
      }
      return;
    }
    presentationState(true);
    const request = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
    try {
      if (!request) throw new Error('Fullscreen unavailable');
      await request.call(document.documentElement);
    } catch { /* Keep the page locked when browser fullscreen is unavailable. */ }
  });
  for (const name of ['fullscreenchange', 'webkitfullscreenchange']) {
    document.addEventListener(name, () => {
      if (!fullscreenElement()) { presentationState(false); stopSound(); }
    });
  }
  // Prevent page gestures; retain the browser/system's own escape controls.
  document.addEventListener('dblclick', e => e.preventDefault(), { passive: false });
  for (const name of ['gesturestart', 'gesturechange', 'touchmove']) {
    document.addEventListener(name, e => { if (presenting) e.preventDefault(); }, { passive: false });
  }
  document.addEventListener('wheel', e => { if (presenting) e.preventDefault(); }, { passive: false });

  resetPlayback('');
  // Open the audio device while the first video is loading. Producing a tone
  // still requires a supported touch with an actual reaction clip.
  prepareAudio();
}, { once: true });
