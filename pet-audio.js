(() => {
  let context;
  let cancelFeedback;
  const buffers = new Map();

  function audio() {
    if (!context) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (AudioContext) context = new AudioContext();
    }
    return context;
  }

  // UI clicks have their own voice. Replacing or locking a feedback video
  // never cancels a click or restarts the animal recording.
  function click(event) {
    if (!event.isTrusted || document.hidden) return;
    try {
      const ctx = audio();
      if (!ctx) return;
      ctx.resume().catch(() => {});
      const tone = ctx.createOscillator();
      const gain = ctx.createGain();
      const t = ctx.currentTime;
      tone.frequency.setValueAtTime(420, t);
      tone.frequency.exponentialRampToValueAtTime(180, t + .035);
      gain.gain.setValueAtTime(.0001, t);
      gain.gain.exponentialRampToValueAtTime(.18, t + .003);
      gain.gain.exponentialRampToValueAtTime(.0001, t + .04);
      tone.connect(gain).connect(ctx.destination);
      tone.onended = () => { tone.disconnect(); gain.disconnect(); };
      tone.start(t);
      tone.stop(t + .045);
    } catch { /* Video interaction is available without an audio device. */ }
  }

  function recording(name) {
    if (!buffers.has(name)) {
      const pending = window.animaAssetURL(name)
        .then(url => fetch(url)).then(response => response.arrayBuffer())
        .then(bytes => audio().decodeAudioData(bytes))
        .catch(error => { buffers.delete(name); throw error; });
      buffers.set(name, pending);
    }
    return buffers.get(name);
  }

  function cue(name, at = 0, level = 1, until = Infinity) {
    return {name, at, level, until};
  }

  function cuesFor(species, id, part) {
    if (species === 'dog') return dogCues(id, part);
    const sleeping = id.startsWith('A13-d') || id === 'A14-b1';
    const purr = cue(sleeping ? 'cat-purr-soft' : 'cat-purr', .06, sleeping ? .72 : .9);
    if (species === 'cat' && id === 'A13-b1-v2') {
      return [purr, cue('cat-meow-short', 2.48, .92, 3.32), cue('cat-meow-long', 4.36, .92, 5.52)];
    }
    return [purr];
  }

  function dogCues(id, part) {
    if (id === 'A13-d2' || id === 'A13-d1') return [cue('dog-sleep-breath', .42, .9)];
    if (id === 'A13-d3') return [cue('dog-head-sleep', 1.24, .85)];
    if (id === 'A13-a3') return [cue('dog-bark-soft', .55, .82)];
    if (id === 'A13-b3') return [cue('dog-bark-double', 2.02, .76)];
    if (id === 'A13-c1') return [cue('dog-head-awake', 1.35, .86)];
    if (id === 'A13-a1' || id === 'A13-b2') return [cue('dog-head-awake', .44, .9)];
    if (id === 'A13-c2' || id === 'A14-a1-v2') return [cue('dog-whine-soft', .30, .9)];
    if (id === 'A14-a3') return [cue('dog-whine-short', 2.92, .92)];
    if (id === 'A13-a2' || id === 'A13-b1-v2') return [cue('dog-whine-short', .72, .92)];
    return [cue(part === 'belly' ? 'dog-whine-soft' : 'dog-whine-short', .3, .9)];
  }

  function stop() {
    cancelFeedback?.();
    cancelFeedback = null;
  }

  async function warm(species, id, part) {
    if (audio()) await Promise.allSettled(cuesFor(species, id, part).map(c => recording(c.name)));
  }

  // Start each cue against the video clock. If the video stalls or seeks,
  // stop its audio immediately and align to the first frame that resumes.
  function play(species, id, part, video) {
    stop();
    if (document.hidden || !audio()) return;
    const cues = cuesFor(species, id, part);
    let cancelled = false;
    let frame;
    let waiting = false;
    const active = new Map();
    const played = new Set();

    function silence() {
      played.clear();
      for (const source of active.values()) {
        try { source.stop(); } catch { /* Already ended. */ }
      }
      active.clear();
    }
    function stall() { waiting = true; silence(); }
    function resume() { waiting = false; }
    function cancel() {
      cancelled = true;
      cancelAnimationFrame(frame);
      silence();
      for (const name of ['waiting', 'seeking', 'pause']) video.removeEventListener(name, stall);
      for (const name of ['playing', 'seeked']) video.removeEventListener(name, resume);
    }
    cancelFeedback = cancel;
    for (const name of ['waiting', 'seeking', 'pause']) video.addEventListener(name, stall);
    for (const name of ['playing', 'seeked']) video.addEventListener(name, resume);

    function render() {
      if (cancelled) return;
      const time = video.currentTime;
      if (video.ended || document.hidden) { stop(); return; }
      if (!waiting && !video.paused && !video.seeking && context.state === 'running') {
        for (const c of cues) {
          if (!c.buffer || time < c.at || played.has(c)) continue;
          const end = Math.min(c.until, c.at + c.buffer.duration, video.duration);
          if (time >= end) continue;
          played.add(c);
          const source = context.createBufferSource();
          source.buffer = c.buffer;
          const gain = context.createGain();
          const t = context.currentTime;
          const rate = video.playbackRate || 1;
          const duration = (end - time) / rate;
          const attack = Math.min(.025, duration / 3);
          const release = Math.min(c.name.startsWith('cat-purr') ? .24 : .08, duration / 3);
          source.playbackRate.value = rate;
          gain.gain.setValueAtTime(0, t);
          gain.gain.linearRampToValueAtTime(c.level, t + attack);
          if (c.name.startsWith('cat-purr')) {
            // Keep the breath audible under a meow without masking its onset.
            for (const call of cues.filter(item => item.name.startsWith('cat-meow'))) {
              const begin = t + (call.at - time) / rate;
              const finish = t + (call.until - time) / rate;
              if (finish <= t || begin >= t + duration - release) continue;
              const down = Math.max(t + attack, begin);
              gain.gain.setValueAtTime(c.level, Math.max(t + attack, down - .08));
              gain.gain.linearRampToValueAtTime(c.level * .32, down);
              gain.gain.setValueAtTime(c.level * .32, Math.max(down, finish));
              gain.gain.linearRampToValueAtTime(c.level, Math.max(down, finish) + .12);
            }
          }
          gain.gain.setValueAtTime(c.level, t + duration - release);
          gain.gain.linearRampToValueAtTime(0, t + duration);
          source.connect(gain).connect(context.destination);
          active.set(c, source);
          source.onended = () => {
            if (active.get(c) === source) active.delete(c);
            source.disconnect(); gain.disconnect();
          };
          source.start(t, time - c.at, end - time);
        }
      }
      frame = requestAnimationFrame(render);
    }
    for (const c of cues) {
      recording(c.name).then(buffer => { c.buffer = buffer; }).catch(() => {});
    }
    render();
  }

  document.addEventListener('anima-unlocked', () => {
    document.querySelector('.demo').addEventListener('click', click, true);
  }, {once: true});
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
  window.addEventListener('pagehide', stop);
  window.animaPetAudio = {play, warm, stop};
})();
