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
  const touchHint = document.querySelector('#touch-hint');
  const headButton = document.querySelector('[data-touch="head"]');
  const bellyButton = document.querySelector('[data-touch="belly"]');
  const poseNames = ['box', 'stand', 'sit', 'prone', 'sleep'];
  const tabs = [...document.querySelectorAll('.pet-tabs [role=tab]')];
  const panel = document.getElementById('pet-panel');
  const originalOptions = Array.from(selector.children, node => node.cloneNode(true));
  let profiles;
  let profile = null;
  let selection = 0;
  const responseIndex = new Map();
  const bridgeIndex = new Map();
  // Actual first/last frames. The exported A6 finishes lying down.
  const endpoints = {
    A1: '41', A2: '11', A3: '22', A4: '33', A5: '11', A6: '13',
    A7: '33', A8: '44', A9: '33', A10: '22', A11: '11',
    'A13-a1': '11', 'A13-b1': '22', 'A13-c1': '33', 'A13-d1': '44',
    'A14-a1': '33', 'A14-b1': '44',
  };
  const head = { 1: 'A13-a1', 2: 'A13-b1', 3: 'A13-c1', 4: 'A13-d1' };
  const belly = { 3: 'A14-a1', 4: 'A14-b1' };
  const originalTouches = new Set([...Object.values(head), ...Object.values(belly)]);
  let touchClips = originalTouches;
  // Input permissions belong to the playing action, even when another clip has the same pose.
  const acceptsHead = new Set(['A2','A3','A4','A7','A8','A9','A10']);
  const acceptsBelly = new Set(['A4','A7','A9']);
  const originalActions = ['A2','A3','A4','A5','A6','A7','A8','A9','A10','A11'];
  let naturalActions = originalActions;
  const minimumSeconds = { A3: 20, A4: 20, A8: 30 };
  const oneShotPreviews = new Set(['A1','A6','A11']);
  const cannotLeadToSleep = new Set(['A1','A2','A5','A6','A11']);
  const responseDecks = new Map();
  function responseDeck(id) {
    if (responseDecks.has(id)) return responseDecks.get(id);
    const deck = decks[0].cloneNode(false);
    deck.id = 'response-' + id;
    deck.style.opacity = '0';
    decks[0].before(deck);
    responseDecks.set(id, deck);
    listenToDeck(deck);
    return deck;
  }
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
    const pair = profile?.actions[id]?.poses || endpoints[id] || id.slice(1);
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
    if (profile) {
      if (!previous) return true;
      const before = profile.actions[previous];
      const after = profile.actions[id];
      if (before.poses.endsWith('1') && after.code === 'A8') return false;
      return !(['A6', 'A11'].includes(before.code) && before.code === after.code);
    }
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
      profile || id === 'A8' || !bag.includes('A8') || !cannotLeadToSleep.has(id) ||
      bag.some(other => other !== 'A8' && !cannotLeadToSleep.has(other))
    ));
    if (index < 0) {
      if (profile) return profile.opening;
      // An insertion may have changed the available predecessor since prefetch.
      // A prone base action makes the deferred bag entry reachable again.
      return 'A7';
    }
    lastNatural = bag.splice(index, 1)[0];
    return lastNatural;
  }

  // Follow the shortest available chain when a template lacks a direct bridge.
  function bridge(from, to) {
    if (!from || from === to) return null;
    if (!profile) return 'B' + from + to;
    // Prefer sitting as the intermediate pose when waking/sleeping footage
    // has no direct bridge.
    const bridges = Object.entries(profile.actions)
      .filter(([, action]) => action.group === 'bridge')
      .sort((a, b) => Number(b[1].poses.endsWith('2')) - Number(a[1].poses.endsWith('2')));
    const queue = [{pose: from, first: null}];
    const seen = new Set([from]);
    for (const node of queue) {
      for (const [id] of bridges) {
        const [start, end] = posesOf(id);
        if (start !== node.pose || seen.has(end)) continue;
        if (end === to) {
          const first = node.first || id;
          const pair = profile.actions[first].poses;
          const choices = Object.keys(profile.actions).filter(key =>
            profile.actions[key].group === 'bridge' && profile.actions[key].poses === pair);
          return choices[(bridgeIndex.get(pair) || 0) % choices.length];
        }
        seen.add(end);
        queue.push({pose: end, first: node.first || id});
      }
    }
    return null;
  }

  function plannedStep(from) {
    const continuation = profile?.actions[current?.id]?.next;
    if (continuation) return {id: continuation, reason: 'sequence'};
    if (!preview) {
      if (!upcoming.length) upcoming.push({id: drawNatural(lastAction), first: true});
      else if (from && !mayFollow(lastAction, upcoming[0].id)) {
        upcoming.unshift({id: drawNatural(lastAction), first: true});
      }
    }
    // A stand-to-sleep path requires an actual intermediate base action.
    // This also applies when returning to a manually selected F4 clip.
    if (!profile && preview && from && !previewWaypoint &&
        (!mayFollow(lastAction, preview) || (from === 1 && posesOf(preview)[0] === 4))) {
      previewWaypoint = 'A7';
    }
    const id = previewWaypoint || preview || upcoming[0].id;
    const [to] = posesOf(id);
    const transition = bridge(from, to);
    if (transition) return {id: transition, reason: 'ambient'};
    const reason = previewWaypoint ? 'ambient' : preview ? 'preview' : id === 'A6' ? 'action' : 'ambient';
    return {id, reason, consumes: !preview, waypoint: Boolean(previewWaypoint)};
  }

  function consumeNatural(id, duration) {
    const entry = upcoming.shift();
    const hold = profile ? profile.actions[id].hold : minimumSeconds[id];
    if (!entry.first || !hold) return;
    // Encoders round the nominal 5/10 s lengths to a neighboring video frame.
    const copies = Math.ceil(hold / Math.max(1, Math.round(duration)));
    for (let i = 1; i < copies; i++) upcoming.unshift({id, first: false});
  }

  function reactionFor(id, part) {
    if (!id) return null;
    if (profile) {
      const choices = profile.actions[id]?.[part];
      const index = responseIndex.get(posesOf(id)[0] + '/' + part) || 0;
      const response = Array.isArray(choices) ? choices[index % choices.length] : choices;
      return touchClips.has(response) && window.animaHasClip(response) ? response : null;
    }
    const [pose] = posesOf(id);
    let clip = null;
    if (part === 'head' && acceptsHead.has(id)) clip = head[pose];
    if (part === 'belly' && acceptsBelly.has(id)) clip = belly[pose];
    return clip && window.animaHasClip(clip) ? clip : null;
  }

  function updateInputs(id, lock = false) {
    feedbackLocked = lock;
    selector.disabled = lock;
    for (const tab of tabs) tab.disabled = lock;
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
  // cannot evict a touch response from either playback deck.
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
    const deck = responseDeck(id);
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
    const pending = [...new Set(options.filter(Boolean))].map(warmResponse);
    if (profile?.species === 'dog' && options[0]) pending.push(dogRecording(options[0]));
    return Promise.allSettled(pending);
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
    const isBridge = profile ? profile.actions[step.id].group === 'bridge' : step.id.startsWith('B');
    if (!isBridge) lastAction = step.id;
    if (profile && isBridge) {
      const pair = profile.actions[step.id].poses;
      bridgeIndex.set(pair, (bridgeIndex.get(pair) || 0) + 1);
    }
    if (step.consumes) consumeNatural(step.id, target.duration);
    if (step.waypoint) previewWaypoint = '';
    const once = profile
      ? !profile.actions[step.id].auto || oneShotPreviews.has(profile.actions[step.id].code) || start !== end
      : oneShotPreviews.has(step.id);
    if (step.reason === 'preview' && (once || touchClips.has(step.id))) {
      preview = '';
      selector.value = '';
    }
    stage.dataset.clip = target.id;
    stage.dataset.action = step.id;
    updatePose();
    const phase = step.reason === 'touch' ? 'feedback' :
      step.reason === 'preview' ? 'preview' : start !== end ? 'transition' : 'idle';
    const label = profile?.actions[step.id]?.label || selector.querySelector('option[value="' + step.id + '"]')?.text;
    setPhase(phase, label);
    updateInputs(step.id, touchClips.has(step.id));
    document.dispatchEvent(new CustomEvent('anima-play', {
      detail: {id: step.id, reason: step.reason, pose: poseNames[start], startPose: start, endPose: end, isTouch: touchClips.has(step.id)}
    }));
    if (step.reason === 'touch' && step.sound) void playTouchSound(step.sound, target);
    preloadNext(end);
  }

  async function play(step) {
    stopSound();
    const version = ++generation;
    const target = touchClips.has(step.id) ? responseDeck(step.id) : standby();
    // Claim the input before the first await so a second event cannot replace a cold response.
    if (touchClips.has(step.id)) updateInputs(step.id, true);
    if (loading && loading !== target && loading !== visible) loading.pause();
    loading = target;
    retry = null;
    try {
      // Before showing an interruptible action, decrypt and attach all of its
      // eligible inputs. A real input then needs neither a network request nor
      // a pose bridge, and the current clip's remaining duration is irrelevant.
      if (step.reason !== 'touch') {
        await Promise.all([prepare(target, step.id), warmResponses(step.id)]);
      } else if (assets.get(target)?.id !== step.id || !target.src || target.error) {
        await prepare(target, step.id);
      }
      if (version !== generation) return;
      if (target.currentTime !== 0) target.currentTime = 0;
      const playing = target.play();
      // A prefetched, decoded response can be displayed in the input event
      // itself. Some browsers still need a first-frame decode for a cold clip.
      const immediate = step.reason === 'touch' &&
        target.readyState >= 2 && !target.seeking;
      if (immediate) present(step, target);
      await playing;
      if (version !== generation) return;
      if (!immediate) present(step, target);
    } catch (error) {
      if (version !== generation) return;
      loading = null;
      updateInputs(current?.id);
      stopSound();
      retry = () => play({...step, sound: null});
      if (error.name === 'NotAllowedError') setPhase('blocked', '点一下开始播放');
      else setPhase('error', '视频暂时无法播放，请重试');
    }
  }

  function resetPlayback(id) {
    ++generation;
    for (const deck of [...decks, ...responseDecks.values()]) {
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
    const opener = profile
      ? (naturalActions.find(next => id && posesOf(next)[0] === posesOf(id)[1]) || profile.opening)
      : touchClips.has(id) ? idleByPose[posesOf(id)[1]] : 'A3';
    bag = shuffled(naturalActions.filter(action => action !== opener));
    lastNatural = opener;
    upcoming = [{id: opener, first: true}];
    current = visible = loading = null;
    delete stage.dataset.action;
    stage.dataset.pose = poseNames[posesOf(id || opener)[0]];
    setPhase('loading', '正在加载视频…');
    void play(plannedStep());
  }

  function chooseProfile(next, tab) {
    ++generation;
    stopSound();
    visible = loading = current = null;
    for (const deck of [...decks, ...responseDecks.values()]) {
      deck.pause();
      deck.removeAttribute('src');
      deck.load();
    }
    for (const deck of [...decks, ...responseDecks.values()]) assets.delete(deck);
    for (const deck of responseDecks.values()) deck.remove();
    responseDecks.clear();
    profile = next;
    responseIndex.clear();
    bridgeIndex.clear();
    window.animaUseProfile(next);
    stage.dataset.species = tab.dataset.species;
    stage.setAttribute('aria-label', next ? next.name + '触摸演示' : '猫咪触摸演示');
    panel.setAttribute('aria-labelledby', tab.id);
    for (const item of tabs) {
      item.setAttribute('aria-selected', String(item === tab));
      item.tabIndex = item === tab ? 0 : -1;
    }
    if (next) {
      const actions = Object.entries(next.actions);
      naturalActions = actions.filter(([, a]) => a.auto).map(([id]) => id);
      touchClips = new Set(actions.filter(([, a]) => a.group === 'touch').map(([id]) => id));
      selector.replaceChildren(new Option('自然播放 · 连续互动', ''));
      for (const [key, label] of Object.entries({base: '基础动作', bridge: '姿态过渡', touch: '互动反馈'})) {
        const group = document.createElement('optgroup');
        group.label = label;
        for (const [id, action] of actions) {
          if (action.group === key) group.append(new Option(action.label, id));
        }
        if (group.children.length) selector.append(group);
      }
    } else {
      naturalActions = originalActions;
      touchClips = originalTouches;
      selector.replaceChildren(...originalOptions.map(node => node.cloneNode(true)));
    }
    selector.value = '';
    document.dispatchEvent(new CustomEvent('anima-profile', {detail: next}));
    resetPlayback('');
  }

  async function selectTab(tab) {
    const version = ++selection;
    if (feedbackLocked) return;
    const species = tab.dataset.species;
    if (tab.getAttribute('aria-selected') === 'true') return;
    try {
      if (species === 'original') return chooseProfile(null, tab);
      if (!profiles) {
        tab.setAttribute('aria-busy', 'true');
        const url = await window.animaAssetURL('templates');
        profiles = await (await fetch(url)).json();
      }
      if (version !== selection || feedbackLocked) return;
      const next = profiles.find(p => p.species === species);
      if (!next) throw Error('Missing template');
      chooseProfile(next, tab);
    } catch {
      if (version === selection) status.textContent = '模板加载失败，请重新选择';
    } finally {
      tab.removeAttribute('aria-busy');
    }
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', event => {
      const target = {ArrowLeft: (index + tabs.length - 1) % tabs.length,
        ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1}[event.key];
      if (target === undefined) return;
      event.preventDefault();
      tabs[target].focus();
      tabs[target].click();
    });
  });

  selector.addEventListener('change', () => {
    if (feedbackLocked) {
      selector.value = preview;
      return;
    }
    stopSound();
    resetPlayback(selector.value);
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
    if (feedbackLocked || part === 'background') return;
    const id = current && reactionFor(current.id, part);
    if (id) {
      if (profile) {
        const key = posesOf(current.id)[0] + '/' + part;
        responseIndex.set(key, (responseIndex.get(key) || 0) + 1);
      }
      // Unlock audio within the actual input gesture, including keyboard activation.
      // Only the matching feedback clip may start the sound.
      const sound = profile?.species === 'dog' ? (part === 'head' ? id : null) : 'tap';
      if (event.isTrusted && sound) resumeAudio();
      void play({id, reason: 'touch', sound: event.isTrusted ? sound : null});
    }
  });

  function listenToDeck(deck) {
    deck.muted = true;
    deck.loop = false;
    deck.addEventListener('timeupdate', () => { if (deck === visible) updatePose(); });
    deck.addEventListener('ended', () => {
      if (deck === visible && !loading && current && deck.ended) void play(plannedStep(current.end));
    });
    deck.addEventListener('error', () => {
      if (deck !== visible || !current || loading) return;
      updateInputs(null);
      stopSound();
      retry = () => play({...current, consumes: false, sound: null});
      setPhase('error', '视频暂时无法播放，请重试');
    });
  }

  decks.forEach(listenToDeck);

  resume.addEventListener('click', () => {
    if (retry) {
      setPhase('loading', '正在加载视频…');
      void retry();
    }
  });

  let audioContext;
  let activeSound;
  let soundVersion = 0;
  const recordings = new Map();

  function stopSound() {
    ++soundVersion;
    if (activeSound) {
      try { activeSound.stop(); } catch { /* The sample may already have ended. */ }
      activeSound = null;
    }
  }
  function prepareAudio() {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (Audio && !audioContext) {
      try { audioContext = new Audio(); } catch { /* Audio is optional. */ }
    }
  }
  function resumeAudio() {
    prepareAudio();
    audioContext?.resume().catch(() => {});
  }
  function dogRecording(id) {
    prepareAudio();
    if (!audioContext) return Promise.resolve(null);
    const name = id.startsWith('A13-d') ? 'dog-head-sleep' : 'dog-head-awake';
    if (!recordings.has(name)) {
      const pending = window.animaAssetURL(name)
        .then(url => fetch(url)).then(response => response.arrayBuffer())
        .then(data => audioContext.decodeAudioData(data))
        .catch(error => { recordings.delete(name); throw error; });
      recordings.set(name, pending);
    }
    return recordings.get(name);
  }

  async function playTouchSound(sound, video) {
    const version = soundVersion;
    if (!audioContext || document.hidden) return;
    try {
      const buffer = sound === 'tap' ? null : await dogRecording(sound);
      await audioContext.resume();
      if (version !== soundVersion || document.hidden || video !== visible ||
          current?.reason !== 'touch' || video.ended) return;
      const t = audioContext.currentTime;
      const gain = audioContext.createGain();
      let source;
      if (buffer) {
        // Play the complete short call with the first reaction frames. A late
        // audio unlock must not introduce a new sound halfway through the clip.
        if (video.currentTime > .35) return;
        source = audioContext.createBufferSource();
        source.buffer = buffer;
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(0.86, t + 0.025);
        source.connect(gain).connect(audioContext.destination);
        source.start(t);
      } else {
        source = audioContext.createOscillator();
        source.type = 'sine';
        source.frequency.setValueAtTime(420, t);
        source.frequency.exponentialRampToValueAtTime(180, t + .035);
        gain.gain.setValueAtTime(.0001, t);
        gain.gain.exponentialRampToValueAtTime(.18, t + .003);
        gain.gain.exponentialRampToValueAtTime(.0001, t + .04);
        source.connect(gain).connect(audioContext.destination);
        source.start(t);
        source.stop(t + .045);
      }
      activeSound = source;
      source.onended = () => {
        if (activeSound === source) activeSound = null;
        source.disconnect();
        gain.disconnect();
      };
    } catch { /* A missing sound must not interrupt the feedback video. */ }
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopSound(); });
  window.addEventListener('pagehide', stopSound);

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
