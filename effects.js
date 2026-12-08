(() => {
  const media = document.querySelector('.media');
  const stage = document.querySelector('.stage');
  const effects = document.createElement('div');
  effects.className = 'pet-effects';
  effects.setAttribute('aria-hidden', 'true');
  media.append(effects);
  const board = media.parentElement;
  const headButton = stage.querySelector('[data-touch="head"]');

  // White fur can be as bright as the studio background. Inside the cat,
  // darker outline pixels surround it along several different scan directions.
  const maskSize = 192;
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = maskCanvas.height = maskSize;
  const maskContext = maskCanvas.getContext('2d', {willReadFrequently: true});
  const coverage = new Uint8Array(maskSize * maskSize);
  const outline = new Uint8Array(coverage.length);

  function protectWhiteFur(video) {
    if (stage.dataset.species !== 'cat') return null;
    const n = maskSize;
    maskContext.drawImage(video, 0, 0, n, n);
    const pixels = maskContext.getImageData(0, 0, n, n).data;
    coverage.fill(0);
    for (let i = 0; i < outline.length; i++) {
      const j = i * 4;
      outline[i] = Math.min(pixels[j], pixels[j + 1], pixels[j + 2]) < 235;
    }
    function scan(first, step, length) {
      let last = first + (length - 1) * step;
      while (first < last && !outline[first]) first += step;
      while (last > first && !outline[last]) last -= step;
      if (!outline[first]) return;
      for (let i = first; i <= last; i += step) coverage[i]++;
    }
    for (let k = 0; k < n; k++) {
      scan(k * n, 1, n);
      scan(k, n, n);
      scan(k, n + 1, n - k);
      scan(k, n - 1, k + 1);
      if (k) {
        scan(k * n, n + 1, n - k);
        scan(k * n + n - 1, n - 1, n - k);
      }
    }
    for (let i = 0; i < coverage.length; i++) {
      coverage[i] = coverage[i] >= 3 ? 255 : coverage[i] === 2 ? 190 : 0;
    }
    return coverage;
  }

  // Retain the original foreground colors. Only near-white, low-contrast areas
  // of the white studio sweep become transparent. Neighboring darker pixels
  // protect the detail of pale fur around the eyes, chin, and paws.
  function createCutout() {
    const canvas = document.createElement('canvas');
    canvas.className = 'pet-cutout';
    canvas.width = canvas.height = 768;
    const gl = canvas.getContext('webgl', {
      alpha: true, premultipliedAlpha: true, antialias: false, depth: false
    });
    if (!gl) return null;
    function compile(type, code) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return null;
      return shader;
    }
    const vertex = compile(gl.VERTEX_SHADER, `
      attribute vec2 p;
      varying vec2 uv;
      void main() {
        uv = vec2(0.5 + 0.5 * p.x, 0.5 - 0.5 * p.y);
        gl_Position = vec4(p, 0.0, 1.0);
      }`);
    const fragment = compile(gl.FRAGMENT_SHADER, `
      precision mediump float;
      varying vec2 uv;
      uniform sampler2D shot;
      uniform sampler2D furMask;
      uniform vec2 stepSize;
      float whiteLevel(vec3 color) { return min(color.r, min(color.g, color.b)); }
      void main() {
        vec3 rgb = texture2D(shot, uv).rgb;
        float center = whiteLevel(rgb);
        float neighbours = (
          whiteLevel(texture2D(shot, uv + vec2(stepSize.x, 0.0)).rgb) +
          whiteLevel(texture2D(shot, uv - vec2(stepSize.x, 0.0)).rgb) +
          whiteLevel(texture2D(shot, uv + vec2(0.0, stepSize.y)).rgb) +
          whiteLevel(texture2D(shot, uv - vec2(0.0, stepSize.y)).rgb)) * 0.25;
        float protectedFur = min(center, mix(center, neighbours, 0.55));
        float inside = texture2D(furMask, uv).r;
        float alpha = max(inside, 1.0 - smoothstep(0.85, 0.965, protectedFur));
        vec4 fur = vec4(clamp(rgb - (1.0 - alpha), vec3(0.0), vec3(alpha)), alpha);
        float chroma = max(rgb.r, max(rgb.g, rgb.b)) - center;
        float ground = smoothstep(0.64, 0.78, uv.y) * smoothstep(0.69, 0.86, center)
          * (1.0 - smoothstep(0.015, 0.045, chroma));
        vec4 shadow = vec4(0.0, 0.0, 0.0, max(0.0, 1.0 - center / 0.965));
        gl_FragColor = mix(fur, shadow, ground * (1.0 - inside));
      }`);
    if (!vertex || !fragment) return null;
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(gl.getUniformLocation(program, 'furMask'), 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const empty = new Uint8Array(1);
    let lastMask;
    const stepSize = gl.getUniformLocation(program, 'stepSize');
    media.insertBefore(canvas, effects);
    canvas.addEventListener('webglcontextlost', () => media.classList.remove('composited'));
    return video => {
      if (gl.isContextLost() || video.readyState < 2) return;
      const mask = protectWhiteFur(video);
      if (mask || lastMask !== mask) {
        gl.activeTexture(gl.TEXTURE1);
        const size = mask ? maskSize : 1;
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, size, size, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, mask || empty);
        lastMask = mask;
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform2f(stepSize, 3 / video.videoWidth, 3 / video.videoHeight);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, video);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      media.classList.add('composited');
    };
  }

  // The tablet browser can disable WebGL. Keep a smaller software canvas in
  // that case so pale fur still displays in its original color.
  function createSoftwareCutout() {
    const canvas = document.createElement('canvas');
    canvas.className = 'pet-cutout';
    canvas.width = canvas.height = 448;
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) return null;
    media.insertBefore(canvas, effects);
    return video => {
      if (video.readyState < 2) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const pixels = frame.data;
      const mask = protectWhiteFur(video);
      for (let i = 0; i < pixels.length; i += 4) {
        if (mask) {
          const x = Math.floor((i / 4 % canvas.width) * maskSize / canvas.width);
          const y = Math.floor(i / 4 / canvas.width * maskSize / canvas.height);
          if (mask[y * maskSize + x] === 255) continue;
        }
        const minimum = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
        if (i >= 4*canvas.width*canvas.height*.73 && minimum > 195 &&
            Math.max(pixels[i], pixels[i+1], pixels[i+2]) - minimum < 6) {
          pixels[i] = pixels[i+1] = pixels[i+2] = 0;
          pixels[i+3] = Math.max(0, 255 * (1 - minimum / 246));
          continue;
        }
        if (minimum <= 217) continue;
        if (minimum >= 246) {
          pixels[i + 3] = 0;
          continue;
        }
        const t = (minimum - 217) / 29;
        const alpha = 1 - t*t*(3 - 2*t);
        for (let k = i; k < i + 3; ++k) pixels[k] = 255 - (255 - pixels[k]) / alpha;
        pixels[i + 3] = alpha * 255;
      }
      ctx.putImageData(frame, 0, 0);
      media.classList.add('composited');
    };
  }

  let renderFrame;
  let renderGeneration = 0;
  // Studio frame measurements, normalized to the square source video.
  const originalPoses = {
    1: {ground: .83, size: 1}, 2: {ground: .80, size: 1},
    3: {ground: .76, size: 1.05}, 4: {ground: .75, size: .94}
  };
  let poses = originalPoses;
  function followVideo(startPose, endPose) {
    const generation = ++renderGeneration;
    const video = document.getElementById(stage.dataset.clip);
    const start = poses[startPose], end = poses[endPose];
    if (!video || !start || !end) return;
    function place(progress) {
      const t = progress*progress*(3 - 2*progress);
      const size = start.size + (end.size - start.size)*t;
      const ground = start.ground + (end.ground - start.ground)*t;
      media.style.setProperty('--pet-scale', size.toFixed(4));
      media.style.setProperty('--pet-ground-offset', ((.80-ground)*size*100).toFixed(3)+'%');
    }
    place(0);
    function nextFrame() {
      if (generation !== renderGeneration) return;
      if (start !== end && video.duration > 0) place(Math.min(1, video.currentTime / video.duration));
      try {
        if (renderFrame) renderFrame(video);
      } catch {
        renderFrame = null;
        media.classList.remove('composited');
        return;
      }
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(nextFrame);
      else if (!video.paused && !video.ended) requestAnimationFrame(nextFrame);
    }
    nextFrame();
  }

  const modeControl = document.getElementById('effect-mode');
  const preference = 'anima-effect-mode';
  let mode = 'feedback';
  try { if (localStorage.getItem(preference) === 'all') mode = 'all'; } catch {}
  modeControl.value = mode;
  modeControl.addEventListener('change', () => {
    mode = modeControl.value === 'all' ? 'all' : 'feedback';
    effects.replaceChildren();
    try { localStorage.setItem(preference, mode); } catch {}
  });

  // Source: the three motion parameter sheets on the BL230 board. The
  // artwork gives curve names, so map those names to CSS easing here.
  const ease = {
    linear: 'linear', basic: 'ease', basicDeceleration: 'cubic-bezier(0, 0, .2, 1)',
    fyDeceleration: 'cubic-bezier(.16, 1, .3, 1)'
  };
  const families = {
    touch: {
      marks: ['touch-star', 'touch-loop', 'touch-diamond'],
      alpha: [[0, 0, ease.basicDeceleration], [400, 1], [1200, 1], [1800, 0]],
      sides: [
        {move: [[0, [624,1248], ease.fyDeceleration], [1800, [312,888]]],
          scale: [[0,.10,ease.fyDeceleration],[3000,.80]], rotate: [[0,15,ease.fyDeceleration],[1800,90]]},
        {move: [[0, [942,890], ease.fyDeceleration], [1800, [1248,572]]],
          scale: [[0,.15,ease.fyDeceleration],[3000,1.10]], rotate: [[0,0,ease.fyDeceleration],[1800,-90]]}
      ]
    },
    action: {
      marks: ['action-flower', 'action-heart', 'action-wave'],
      alpha: [[0,0,ease.basic],[1000,1],[1800,1,ease.basic],[3000,0]],
      sides: [
        {move: [[0,[584,946]],[1800,[384,694]],[3000,[219,618]]],
          scale: [[0,.10,ease.basic],[3000,.80]], rotate: [[0,0,ease.basic],[3000,90]]},
        {move: [[0,[916,1086]],[1800,[1128,924]],[3000,[1286,884]]],
          scale: [[0,.25,ease.basic],[3000,1.10]], rotate: [[0,0,ease.basic],[3000,-90]]}
      ]
    }
  };
  const cycles = { tap: 0, touch: 0, action: 0 };
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const images = new Map();
  const pendingImages = new Map();

  function loadImage(name) {
    if (images.has(name)) return Promise.resolve(images.get(name));
    if (!pendingImages.has(name)) {
      const loading = window.animaAssetURL(name).then(async src => {
        const artwork = new Image();
        artwork.src = src;
        await artwork.decode();
        images.set(name, artwork);
        return artwork;
      }).finally(() => pendingImages.delete(name));
      pendingImages.set(name, loading);
    }
    return pendingImages.get(name);
  }

  function animateTrack(icon, property, points, format) {
    const duration = points[points.length - 1][0];
    const keyframes = points.map(([time, value, curve]) => ({
      [property]: format(value),
      offset: time / duration,
      easing: curve || ease.linear
    }));
    return icon.animate(keyframes, {duration, fill: 'both'});
  }

  // Offsets in the 1600px Figma circle. Each pair keeps its own sides and
  // direction: original, left slightly higher, then right slightly higher.
  const layouts = [
    {left: [0, 0], right: [0, 0]},
    {left: [36, -72], right: [-28, 76]},
    {left: [-28, 68], right: [28, -60]}
  ];
  // Furthest painted pixel from the center of each original transparent PNG.
  // This allows the artwork near the screen edge to rotate without clipping.
  const inkRadius = {
    'touch-star': 206, 'touch-loop': 220, 'touch-diamond': 129,
    'action-flower': 153, 'action-heart': 180, 'action-wave': 230
  };

  function positionedPath(track, offset, name, artwork) {
    const half = media.clientWidth / 2;
    const peak = Math.max(...track.scale.map(point => point[1]));
    const edgeGap = inkRadius[name] * peak + 12;
    const safeRadius = half - Math.hypot(artwork.naturalWidth, artwork.naturalHeight) * peak / 2 - 12;
    const minX = Math.max(0, -media.offsetLeft) + edgeGap;
    const maxX = Math.min(2 * half, board.clientWidth - media.offsetLeft) - edgeGap;
    const minY = Math.max(0, -media.offsetTop) + edgeGap;
    const maxY = Math.min(2 * half, board.clientHeight - media.offsetTop) - edgeGap;

    // The rectangle and circle are both convex. Keeping every keyframe inside
    // their inset intersection keeps every interpolated position inside too.
    return track.move.map(([time, [x, y], easing]) => {
      const dx = Math.max(minX, Math.min(maxX, x + offset[0])) - half;
      const dy = Math.max(minY, Math.min(maxY, y + offset[1])) - half;
      const distance = Math.hypot(dx, dy);
      const k = distance > safeRadius ? safeRadius / distance : 1;
      return [time, [half + dx * k, half + dy * k], easing];
    });
  }

  // Hotspots are in artboard percentages. The effect layer lives inside the
  // circle, including the portion above the screen, so convert to local pixels.
  function protectFace() {
    if (!effects.childElementCount) return;
    const style = headButton.style;
    const w = parseFloat(style.width) * board.clientWidth / 100;
    const h = parseFloat(style.height) * board.clientHeight / 100;
    let mask = 'none';
    if (!headButton.hidden && w > 0 && h > 0) {
      const x = parseFloat(style.left) * board.clientWidth / 100 + w / 2 - media.offsetLeft;
      const y = parseFloat(style.top) * board.clientHeight / 100 + h / 2 - media.offsetTop;
      mask = `radial-gradient(ellipse ${w * .56}px ${h * .56}px at ${x}px ${y}px, transparent 94%, black 104%)`;
    }
    effects.style.maskImage = mask;
    effects.style.webkitMaskImage = mask;
  }
  new MutationObserver(protectFace).observe(headButton, {
    attributes: true, attributeFilter: ['style', 'hidden']
  });

  let currentBurst;
  let fadingBurst;
  function showBurst(burst) {
    fadingBurst?.remove();
    fadingBurst = currentBurst;
    if (fadingBurst?.isConnected) {
      const old = fadingBurst;
      old.animate([{opacity: 1}, {opacity: 0}], {duration: 160, fill: 'forwards'})
        .finished.then(() => old.remove(), () => {});
    }
    currentBurst = burst;
    effects.append(burst);
  }

  function animateFamily(next, origin = 'playback') {
    const {marks, sides, alpha} = families[next];
    const cycle = origin === 'tap' ? 'tap' : next;
    const index = cycles[cycle]++;
    const name = marks[index % marks.length];
    const layout = layouts[index % layouts.length];
    const burst = document.createElement('div');
    burst.className = 'pet-fx-burst';
    burst.dataset.family = next;
    burst.dataset.origin = origin;
    showBurst(burst);
    protectFace();
    function render(artwork) {
      if (!burst.isConnected) return;
      for (const [side, tracks] of sides.entries()) {
        const offset = side === 0 ? layout.left : layout.right;
        const path = positionedPath(tracks, offset, name, artwork);
        const icon = artwork.cloneNode();
        icon.alt = '';
        icon.className = 'pet-fx-icon';
        icon.dataset.fxFamily = next;
        icon.style.width = artwork.naturalWidth + 'px';
        icon.style.height = artwork.naturalHeight + 'px';
        icon.style.marginLeft = -artwork.naturalWidth / 2 + 'px';
        icon.style.marginTop = -artwork.naturalHeight / 2 + 'px';
        burst.append(icon);
        const xy = ([x,y]) => x + 'px ' + y + 'px';
        if (reducedMotion.matches) {
          icon.style.translate = xy(path.at(-1)[1]);
          icon.style.scale = String(tracks.scale[tracks.scale.length-1][1]);
        } else {
          animateTrack(icon, 'translate', path, xy);
          animateTrack(icon, 'scale', tracks.scale, String);
          animateTrack(icon, 'rotate', tracks.rotate, angle => angle + 'deg');
        }
        animateTrack(icon, 'opacity', alpha, String);
      }
      // Keep even the invisible tail of the 3000 ms touch-scale track.
      const endTime = Math.max(alpha.at(-1)[0], ...sides.map(side => side.scale.at(-1)[0]));
      window.setTimeout(() => burst.remove(), endTime);
    }
    if (images.has(name)) render(images.get(name));
    else loadImage(name).then(render).catch(() => burst.remove());
  }

  const isHotspot = part => part === 'head' || part === 'belly';
  document.addEventListener('anima-touch', ({detail}) => {
    // Accepted touches have one owner: the event that presents their response.
    if (mode === 'all' && detail.userInput && !detail.accepted && isHotspot(detail.part))
      animateFamily('touch', 'tap');
  });
  document.addEventListener('anima-profile', event => {
    ++renderGeneration;
    poses = event.detail?.poses || originalPoses;
    media.classList.remove('composited');
    effects.replaceChildren();
    for (const key of Object.keys(cycles)) cycles[key] = 0;
  });
  document.addEventListener('anima-play', event => {
    const {reason, startPose, endPose, interactionPart} = event.detail;
    followVideo(startPose, endPose);
    if (reason === 'touch' && isHotspot(interactionPart)) animateFamily('touch', 'tap');
  });
  document.addEventListener('anima-unlocked', () => {
    for (const {marks} of Object.values(families)) {
      for (const mark of marks) loadImage(mark).catch(() => {});
    }
    renderFrame = createCutout() || createSoftwareCutout();
    const dock = document.querySelector('.dock');
    window.animaAssetURL('dock').then(src => { dock.src = src; }).catch(() => {});
  }, {once: true});
})();
