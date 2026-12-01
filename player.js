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
  const modes = document.querySelectorAll('[data-mode]');
  const poseNames = ['', 'stand', 'sit', 'prone', 'sleep'];
  const labels = Object.fromEntries(Array.from(selector.options, option => [option.value, option.text]));
  const endpoints = {
    A1: '41', A2: '11', A3: '22', A4: '33', A5: '11', A6: '13',
    A7: '33', A8: '44', A9: '33', A10: '22', A11: '11', A12: '22',
    'A13-a1': '11', 'A13-b1': '22', 'A13-c1': '33', 'A13-d1': '44',
    'A14-a1': '33', 'A14-b1': '44',
  };

  // The last frame of every segment matches the first frame of the next one,
  // including the join between the end of the playlist and its beginning.
  const allActions = [
    'A3', 'B21', 'A2', 'B13', 'A4', 'B34', 'A8', 'B41',
    'A5', 'B12', 'A10', 'B23', 'A9', 'B32', 'A13-b1', 'A12',
    'B24', 'A14-b1', 'B43', 'A7', 'B31', 'A11', 'A6', 'A14-a1',
    'B34', 'A1', 'A13-a1', 'B13', 'A13-c1', 'B34', 'A13-d1', 'B42',
  ];
  const headReactions = ['', 'A13-a1', 'A13-b1', 'A13-c1', 'A13-d1'];
  const bellyReactions = [
    [], ['B13', 'A14-a1', 'B31'], ['B23', 'A14-a1', 'B32'], ['A14-a1'], ['A14-b1']
  ];

  function posesOf(id) {
    const pair = endpoints[id] || id.slice(1);
    return [Number(pair[0]), Number(pair[1])];
  }

  function previewPlan(id) {
    const [start, end] = posesOf(id);
    if (start === end) return [id];
    // There is no direct standing-to-sleeping transition in this workflow.
    if (end === 1 && start === 4) return [id, 'B13', 'B34'];
    return [id, 'B' + end + start];
  }

  let plan = allActions;
  let nextIndex = 0;
  let interaction = [];
  let pendingTouch = null;
  let visible = null;
  let current = null;
  let switching = false;
  let retry = null;
  let generation = 0;
  let mode = 'immediate';

  function setPhase(phase, text) {
    stage.dataset.phase = phase;
    status.textContent = text;
    resume.hidden = phase !== 'blocked' && phase !== 'error';
    resume.textContent = phase === 'error' ? '重试播放' : '点一下开始播放';
  }

  function planReason(id) {
    if (selector.value) return 'preview';
    if (id === 'A12') return 'alert';
    if (id === 'A6') return 'action';
    return 'ambient';
  }

  function takeNext() {
    if (interaction.length) return { id: interaction.shift(), reason: 'touch' };
    const id = plan[nextIndex];
    nextIndex = (nextIndex + 1) % plan.length;
    return { id, reason: planReason(id) };
  }

  function queueReaction(pose) {
    const clips = pendingTouch === 'head' ? [headReactions[pose]] : bellyReactions[pose];
    // All reaction paths end at their input pose, so an interrupted playlist
    // or an earlier reaction's pending return leg can continue at this join.
    interaction.unshift(...clips);
    pendingTouch = null;
  }

  function standbyDeck() {
    return visible === decks[0] ? decks[1] : decks[0];
  }

  function primeNext(version) {
    const id = interaction[0] || plan[nextIndex];
    const standby = standbyDeck();
    window.animaClipURL(id).then(url => {
      if (version === generation && standby !== visible && standby.src !== url) {
        standby.src = url;
      }
    }).catch(() => {}); // A real play request retries a failed background preload.
  }

  function updatePose() {
    if (!visible || !current) return;
    const atEndPose = visible.duration > 0 && visible.currentTime >= visible.duration / 2;
    stage.dataset.pose = poseNames[atEndPose ? current.end : current.start];
  }

  function present(step, target, version) {
    if (visible && visible !== target) visible.pause();
    visible = target;
    const [start, end] = posesOf(step.id);
    current = { ...step, start, end };
    stage.dataset.clip = target.id;
    stage.dataset.action = step.id;
    updatePose();
    switching = false;
    let phase = 'idle';
    if (step.reason === 'touch') phase = 'feedback';
    else if (step.reason === 'preview') phase = 'preview';
    else if (start !== end) phase = 'transition';
    setPhase(phase, labels[step.id]);
    document.dispatchEvent(new CustomEvent('anima-play', {
      detail: { id: step.id, reason: step.reason, pose: poseNames[start], startPose: start, endPose: end }
    }));
    primeNext(version);
  }

  async function play(step) {
    const version = ++generation;
    const target = standbyDeck();
    switching = true;
    retry = null;
    try {
      const url = await window.animaClipURL(step.id);
      if (version !== generation) return;
      if (target.src !== url || target.error) target.src = url;
      if (target.currentTime !== 0) target.currentTime = 0;
      await target.play();
      if (version !== generation) return;
      present(step, target, version);
    } catch (error) {
      if (version !== generation) return;
      retry = () => play(step);
      if (error.name === 'NotAllowedError') setPhase('blocked', '点一下开始播放');
      else setPhase('error', '视频暂时无法播放，请重试');
    }
  }

  function advance() {
    if (switching) return;
    if (pendingTouch && current) queueReaction(current.end);
    void play(takeNext());
  }

  function resetPlayback() {
    ++generation;
    for (const deck of decks) deck.pause();
    current = null;
    stage.dataset.pose = poseNames[posesOf(selector.value || allActions[0])[0]];
    delete stage.dataset.action;
    nextIndex = 0;
    interaction = [];
    pendingTouch = null;
    plan = selector.value ? previewPlan(selector.value) : allActions;
    setPhase('loading', '正在加载视频…');
    void play(takeNext());
  }

  selector.addEventListener('change', () => {
    stopSound();
    resetPlayback();
  });

  for (const button of modes) {
    button.addEventListener('click', () => {
      mode = button.dataset.mode;
      for (const choice of modes) {
        choice.setAttribute('aria-pressed', String(choice === button));
      }
    });
  }

  stage.addEventListener('click', event => {
    if (event.target.closest('.resume, .pet-effect-replay')) return;
    const hotspot = event.target.closest('[data-touch]');
    const part = hotspot?.dataset.touch || 'background';
    const box = stage.getBoundingClientRect();
    const buttonBox = hotspot?.getBoundingClientRect();
    const keyboard = event.detail === 0 && buttonBox;
    const px = keyboard ? buttonBox.x + buttonBox.width / 2 : event.clientX;
    const py = keyboard ? buttonBox.y + buttonBox.height / 2 : event.clientY;
    document.dispatchEvent(new CustomEvent('anima-touch', {
      detail: {
        part, target: part, pose: stage.dataset.pose,
        x: (px - box.x) / box.width * 100,
        y: (py - box.y) / box.height * 100
      }
    }));
    if (!hotspot) return;
    void touchSound();
    pendingTouch = part;
    if (!current || switching) return;
    // Never cut a pose transition or a reaction in half. Repeated taps still
    // emit their own visuals immediately; only the latest video request waits.
    if (mode === 'immediate' && current.start === current.end && current.reason !== 'touch') {
      queueReaction(current.start);
      void play(takeNext());
    } else {
      setPhase('waiting', '已收到' + (part === 'head' ? '摸头' : '摸肚子') + '，当前动作结束后回应');
    }
  });

  for (const deck of decks) {
    deck.muted = true;
    deck.loop = false;
    deck.addEventListener('timeupdate', () => { if (deck === visible) updatePose(); });
    deck.addEventListener('ended', () => { if (deck === visible) advance(); });
    deck.addEventListener('error', () => {
      if (deck !== visible || !current || switching) return;
      retry = () => play(current);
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
  async function touchSound() {
    stopSound();
    const version = soundVersion;
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) return;
      audioContext ||= new Audio();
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

  resetPlayback();
}, { once: true });
