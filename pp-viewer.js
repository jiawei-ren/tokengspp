// Reuse the site's self-contained SuperSplat HTML without another bundled copy.
// Example: pp-viewer.html?file=assets/tokengspp/scene.ply
// Optional camera=x,y,z&target=x,y,z&up=x,y,z&fov=65 use viewer coordinates.
// Query fov follows SuperSplat (horizontal in landscape, vertical in portrait).
// Optional vfov keeps the input camera's vertical framing at any viewport size.
// comparison=1 enables parent camera events; id is echoed as viewerId.
// Same-origin parent messages use channel 'tokengspp-viewer': ready/camera carry
// state {position:[3],target:[3],up:[3],fov:<VERTICAL degrees>}. Commands are
// set-camera (silent), request-camera, and reset. Errors carry a message string.
const frame = document.querySelector('#viewer');
const status = document.querySelector('#status');
const title = document.querySelector('#status-title');
const detail = document.querySelector('#status-detail');
const progress = document.querySelector('#progress');
const reset = document.querySelector('#reset');
const fit = document.querySelector('#fit');
const fullscreen = document.querySelector('#fullscreen');
const params = new URLSearchParams(location.search);
const channel = 'tokengspp-viewer';
const comparison = params.get('comparison') === '1';
const viewerId = (params.get('id') || '').slice(0, 100);
let failed = false;
let timeout;
let ready = false;
let pendingCamera;

function notifyParent(type, extra = {}) {
  if (parent !== window) parent.postMessage({ channel, type, viewerId, ...extra }, location.origin);
}

function fail(message) {
  if (failed) return;
  failed = true;
  clearTimeout(timeout);
  title.textContent = 'The 3D view could not open';
  detail.textContent = message;
  document.querySelector('#loader').hidden = true;
  progress.hidden = true;
  document.querySelector('#failure-actions').hidden = false;
  status.hidden = false;
  reset.disabled = fit.disabled = true;
  // Unload the renderer to release its GPU context after a failure.
  frame.removeAttribute('srcdoc');
  frame.src = 'about:blank';
  notifyParent('error', { message });
}

function sceneURL(value) {
  // Accept local release assets and the three original comparison scenes.
  // Reject protocols, encoded path separators, traversal, queries and fragments.
  const releaseAsset = /^assets\/tokengspp\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.ply$/;
  const originalAsset = /^ply\/dl3dv\/(?:1|21|27)-0\.ply$/;
  if (!value || !(releaseAsset.test(value) || originalAsset.test(value))
      || value.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('Choose a reconstruction from the TokenGS++ page. Its 3D asset link is missing or invalid.');
  }
  const base = new URL('.', location.href);
  const result = new URL(value, base);
  if (result.origin !== base.origin || !result.pathname.startsWith(base.pathname)) {
    throw new Error('This viewer can open only local TokenGS reconstruction assets.');
  }
  return result;
}

function vector(name, fallback) {
  if (!params.has(name)) return fallback;
  const values = params.get(name).split(',').map(value => value.trim() ? Number(value) : NaN);
  if (values.length !== 3 || values.some(value => !Number.isFinite(value) || Math.abs(value) > 1e6)) {
    throw new Error(`The ${name} setting must contain three finite coordinates.`);
  }
  return values;
}

// The public message API uses vertical degrees, independently of viewport shape.
// Copy only known fields; malformed or degenerate parent commands are ignored.
function cameraState(value) {
  const validVector = vector => Array.isArray(vector) && vector.length === 3
    && vector.every(number => typeof number === 'number' && Number.isFinite(number) && Math.abs(number) <= 1e6);
  if (!value || !validVector(value.position) || !validVector(value.target)
      || !validVector(value.up ?? [0, 1, 0]) || typeof value.fov !== 'number'
      || !Number.isFinite(value.fov) || value.fov < 1 || value.fov > 179) return null;
  const forward = value.target.map((number, index) => number - value.position[index]);
  const up = value.up ?? [0, 1, 0];
  const distance = Math.hypot(...forward);
  const upLength = Math.hypot(...up);
  const cross = [forward[1] * up[2] - forward[2] * up[1], forward[2] * up[0] - forward[0] * up[2], forward[0] * up[1] - forward[1] * up[0]];
  if (distance < 1e-7 || upLength < 1e-7 || Math.hypot(...cross) < distance * upLength * 1e-7) return null;
  return { position: value.position.slice(), target: value.target.slice(), up: up.slice(), fov: value.fov };
}

// Installed inside the existing runtime's camera closure, without duplicating or
// modifying the bundled file. Native orbit, pan, zoom and focus remain active.
function cameraAdapter({ app, entity, Vec3, Quat, Mat4, Pose, readPose, applyPose, saveReset }) {
  const camera = entity.camera;
  const device = app.graphicsDevice;
  const asArray = vector => [vector.x, vector.y, vector.z];
  const aspect = () => device.width / Math.max(1, device.height);
  const verticalFov = () => camera.horizontalFov
    ? 2 * Math.atan(Math.tan(camera.fov * Math.PI / 360) / aspect()) * 180 / Math.PI : camera.fov;
  const read = () => {
    const pose = readPose();
    return {
      position: asArray(pose.position), target: asArray(pose.getFocus(new Vec3())),
      up: asArray(new Quat().setFromEulerAngles(pose.angles).transformVector(Vec3.UP, new Vec3())),
      fov: verticalFov(),
    };
  };
  let fixedVerticalFov = null;
  let silent = true;
  let active = false;
  let lastSent = null;
  let lastTime = 0;
  const applyFov = () => {
    if (fixedVerticalFov === null) return;
    camera.fov = camera.horizontalFov
      ? 2 * Math.atan(Math.tan(fixedVerticalFov * Math.PI / 360) * aspect()) * 180 / Math.PI : fixedVerticalFov;
    app.renderNextFrame = true;
  };
  const apply = value => {
    const next = window.ppValidateCamera(value);
    if (!next) return;
    silent = true;
    const position = new Vec3(next.position);
    const target = new Vec3(next.target);
    const angles = new Quat().setFromMat4(new Mat4().setLookAt(position, target, new Vec3(next.up))).getEulerAngles(new Vec3());
    // Quaternion conversion chooses yaw in [-90, 90], which can express an
    // ordinary forward-facing camera with a 180-degree pitch. Choose its
    // equivalent Euler representation before the native orbit pitch clamp.
    if (Math.abs(angles.x) > 90) {
      angles.x += angles.x > 0 ? -180 : 180;
      angles.y = 180 - angles.y;
      angles.z += 180;
    }
    applyPose(new Pose(position, angles, position.distance(target)));
    fixedVerticalFov = next.fov;
    applyFov();
    lastSent = read();
  };
  const changed = (left, right) => !right || ['position', 'target', 'up'].some(key =>
    left[key].some((value, index) => Math.abs(value - right[key][index]) > 1e-6)) || Math.abs(left.fov - right.fov) > 1e-6;
  const emit = () => {
    const value = read();
    lastSent = value;
    lastTime = performance.now();
    window.ppCameraChanged?.(value);
  };
  const localInput = event => { if (!event || event.isTrusted) silent = false; };
  ['pointerdown', 'wheel', 'dblclick'].forEach(name => device.canvas.addEventListener(name, localInput, { capture: true, passive: true }));
  window.addEventListener('keydown', localInput, true);
  // Runs after the native update and keeps the final damped pose, even when no
  // new render was needed in the last 50 ms. Remote changes never echo.
  app.on('update', () => {
    if (active && !silent && performance.now() - lastTime >= 50 && changed(read(), lastSent)) emit();
  });
  device.on('resizecanvas', applyFov);
  if (window.ppInitialUp) {
    apply({ ...read(), up: window.ppInitialUp });
    saveReset(readPose());
    fixedVerticalFov = null;
  }
  if (window.ppInitialVerticalFov != null) {
    fixedVerticalFov = window.ppInitialVerticalFov;
    applyFov();
  }
  const initial = read();
  window.ppInstallCameraBridge({
    read, apply, request: emit, local: () => localInput(),
    activate: () => { active = true; lastSent = read(); },
    reset: () => { apply(initial); localInput(); emit(); },
  });
}

// This bootstrap runs inside the bundled viewer before its runtime initializes.
function bootstrap(config, origin, validate, initialUp, initialVerticalFov) {
  window.sse = config;
  window.ppValidateCamera = validate;
  window.ppInitialUp = initialUp;
  window.ppInitialVerticalFov = initialVerticalFov;
  let bridge;
  let pending;
  let app;
  let firstFrameSeen = false;
  let rendererFailed = false;
  const notify = (type, extra = {}) => parent.postMessage({ channel: 'tokengspp-viewer', type, ...extra }, origin);
  const reportError = error => {
    if (rendererFailed) return;
    rendererFailed = true;
    const message = typeof error === 'string' ? error : error?.message;
    notify('error', { message: typeof message === 'string' ? message.replace(/\s+/g, ' ').trim().slice(0, 400) : '' });
  };
  const checkGraphicsDevice = () => {
    const device = app?.graphicsDevice;
    if (!device?.isWebGL2 || typeof device.gl?.isContextLost !== 'function') {
      throw new Error('The renderer did not create a WebGL 2 graphics context.');
    }
    if (device.gl.isContextLost()) throw new Error('The renderer lost its WebGL 2 graphics context.');
  };
  const reportReady = () => {
    if (!firstFrameSeen || !app || rendererFailed) return;
    try {
      checkGraphicsDevice();
      document.querySelector('#orbitCamera')?.click();
      bridge?.activate();
      notify('ready', { state: bridge?.read() });
    } catch (error) {
      reportError(error);
    }
  };
  // The bundled engine reports these failures to the console without throwing.
  // Keep its full console diagnostic and forward only the bounded error text.
  const originalConsoleError = console.error;
  console.error = (...args) => {
    originalConsoleError.apply(console, args);
    if (typeof args[0] === 'string' && /^Failed to (?:compile (?:vertex|fragment) shader:|link shader program\.)/.test(args[0])) {
      reportError(args[0]);
    }
  };
  window.ppCameraChanged = state => notify('camera', { state });
  window.ppInstallCameraBridge = value => {
    bridge = value;
    if (pending) { bridge.apply(pending); pending = null; }
  };
  window.firstFrame = () => {
    firstFrameSeen = true;
    reportReady();
  };
  window.addEventListener('error', event => reportError(event.error || event.message));
  window.addEventListener('unhandledrejection', event => reportError(event.reason));
  window.addEventListener('message', event => {
    if (event.source !== parent || event.origin !== origin || event.data?.channel !== 'tokengspp-viewer') return;
    if (event.data.type === 'set-camera') {
      const next = validate(event.data.state);
      if (next) { if (bridge) bridge.apply(next); else pending = next; }
    }
    if (event.data.type === 'request-camera') bridge?.request();
    if (event.data.type === 'reset') bridge?.reset();
    if (event.data.type === 'fit') { bridge?.local(); document.querySelector('#frame')?.click(); }
  });
  document.addEventListener('DOMContentLoaded', async () => {
    try {
      ({ app } = await document.querySelector('pc-app').ready());
      checkGraphicsDevice();
      app.assets.on('error', () => notify('asset-error'));
      const watch = asset => {
        if (asset.type !== 'gsplat') return;
        asset.on('progress', (received, length) => {
          if (length > 0) notify('progress', { value: Math.min(100, received / length * 100) });
        });
      };
      app.assets.on('add', watch);
      app.assets.filter(asset => asset.type === 'gsplat').forEach(watch);
      app.graphicsDevice.canvas.addEventListener('webglcontextlost', () => {
        rendererFailed = true;
        notify('context-lost');
      });
      reportReady();
    } catch (error) {
      reportError(error);
    }
  });
}

function notifyViewer(type, extra = {}) {
  frame.contentWindow?.postMessage({ channel, type, ...extra }, location.origin);
}
reset.addEventListener('click', () => {
  notifyViewer('reset');
  notifyParent('reset');
});
fit.addEventListener('click', () => notifyViewer('fit'));
document.querySelector('#retry').addEventListener('click', () => location.reload());
fullscreen.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    const notice = document.querySelector('#notice');
    notice.textContent = 'Full screen is unavailable in this browser. Open the viewer in a separate tab for a larger view.';
    notice.hidden = false;
    setTimeout(() => { notice.hidden = true; }, 6000);
  }
});
document.addEventListener('fullscreenchange', () => {
  fullscreen.textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
});
window.addEventListener('message', event => {
  if (event.source === parent && parent !== window && event.origin === location.origin && event.data?.channel === channel && !failed) {
    if (event.data.type === 'set-camera') {
      const state = cameraState(event.data.state);
      if (state) { if (ready) notifyViewer('set-camera', { state }); else pendingCamera = state; }
    } else if (ready && ['reset', 'request-camera'].includes(event.data.type)) notifyViewer(event.data.type);
    return;
  }
  if (event.source !== frame.contentWindow || event.origin !== location.origin || event.data?.channel !== channel || failed) return;
  if (event.data.type === 'ready') {
    ready = true;
    clearTimeout(timeout);
    status.hidden = true;
    reset.disabled = fit.disabled = false;
    if (pendingCamera) { notifyViewer('set-camera', { state: pendingCamera }); pendingCamera = null; }
    notifyParent('ready', { state: cameraState(event.data.state) });
  } else if (event.data.type === 'camera') {
    const state = cameraState(event.data.state);
    if (comparison && state) notifyParent('camera', { state });
  } else if (event.data.type === 'progress') {
    const value = Number(event.data.value);
    if (!Number.isFinite(value)) return;
    progress.value = value;
    detail.textContent = value >= 100 ? 'Preparing the first 3D frame…' : `Downloading reconstruction · ${Math.round(value)}%`;
  } else if (event.data.type === 'asset-error') {
    fail('The reconstruction could not be downloaded. Please try again, or download the PLY to open it in another viewer.');
  } else if (event.data.type === 'context-lost') {
    fail('The browser ran out of graphics resources. Close other 3D tabs and try again, or download the PLY.');
  } else if (event.data.type === 'error') {
    const message = typeof event.data.message === 'string' ? event.data.message.replace(/\s+/g, ' ').trim().slice(0, 400) : '';
    fail(message ? `The renderer could not start: ${message} Try again, or download the PLY to open it in another viewer.`
      : 'The renderer could not start. Try a browser with WebGL 2 enabled, or download the PLY to explore it in another viewer.');
  }
});

async function start() {
  if (!['http:', 'https:'].includes(location.protocol)) {
    throw new Error('Open this page through the local website preview so the browser can load its 3D assets.');
  }
  const contentURL = sceneURL(params.get('file'));
  const requestedLabel = params.get('label');
  const label = ['TokenGS', 'TokenGS++', 'QuerySplat', 'Experimental 8-view demo'].includes(requestedLabel) ? requestedLabel
    : params.get('file').startsWith('ply/') ? 'TokenGS' : 'TokenGS++';
  document.title = `${label} · Interactive reconstruction`;
  document.querySelector('.badge').textContent = comparison ? label : `${label} · 3D reconstruction`;
  frame.title = `Interactive ${label} Gaussian reconstruction`;
  document.body.classList.toggle('comparison', comparison);
  if (comparison) document.querySelector('.hint').textContent = 'Drag to orbit · Scroll to zoom';
  const download = document.querySelector('#download');
  download.href = contentURL.href;
  download.hidden = false;
  const position = vector('camera', [0, 0, 0]);
  const target = vector('target', [0, 0, 1]);
  const up = params.has('up') ? vector('up', [0, 1, 0]) : null;
  if (position.every((value, index) => value === target[index])) {
    throw new Error('The camera position and look target must be different.');
  }
  const fov = params.has('fov') ? Number(params.get('fov')) : 65;
  if (!Number.isFinite(fov) || fov < 10 || fov > 120) throw new Error('The field of view must be between 10 and 120 degrees.');
  const vfov = params.has('vfov') ? Number(params.get('vfov')) : null;
  if (vfov !== null && (!Number.isFinite(vfov) || vfov < 1 || vfov > 179)) {
    throw new Error('The vertical field of view must be between 1 and 179 degrees.');
  }
  if (up && !cameraState({ position, target, up, fov })) throw new Error('The camera up direction must be nonzero and distinct from its viewing direction.');

  const probe = document.createElement('canvas');
  const gl = probe.getContext('webgl2');
  if (!gl) throw new Error('This browser does not support WebGL 2. Enable graphics acceleration, try another browser, or download the PLY.');
  gl.getExtension('WEBGL_lose_context')?.loseContext();

  const response = await fetch(new URL('supersplat.html', location.href));
  if (!response.ok) throw new Error('The local 3D viewer could not be loaded. Please try again.');
  const source = new DOMParser().parseFromString(await response.text(), 'text/html');
  // The bundled page includes an analytics tag; it is unrelated to rendering.
  source.querySelectorAll('script[src]').forEach(script => script.remove());
  const configScript = [...source.querySelectorAll('script')].find(script => script.textContent.includes('window.sse ='));
  if (!configScript) throw new Error('The bundled 3D viewer is incompatible with this page.');
  const anchor = '// initialize the camera entity to initial position and kick off the';
  const runtime = [...source.querySelectorAll('script[type="module"]')].find(script => script.textContent.includes(anchor));
  if (!runtime || runtime.textContent.split(anchor).length !== 2) throw new Error('The bundled 3D camera controls are incompatible with this page.');
  runtime.textContent = runtime.textContent.replace(anchor, `(${cameraAdapter.toString()})({
    app, entity, Vec3, Quat, Mat4, Pose,
    readPose: () => activePose,
    saveReset: next => resetPose.copy(next),
    applyPose: next => {
      state.cameraMode = 'orbit';
      activePose.copy(next); prevPose.copy(next); pose.copy(next);
      orbitCamera.attach(next, false); flyCamera.attach(next, false);
      currCamera = orbitCamera; transitionTimer = 1;
      controller.frame.read();
      entity.setPosition(next.position); entity.setEulerAngles(next.angles);
      app.renderNextFrame = true;
    }
  });\n${anchor}`);
  const config = {
    settings: {
      camera: { fov, position, target, startAnim: 'none', animTrack: null },
      background: { color: [0.08, 0.095, 0.085] },
      animTracks: [],
    },
    contentUrl: contentURL.href,
    contents: null,
    params: { noui: true, noanim: true },
  };
  configScript.removeAttribute('type');
  // Escape '<' so URL/config text cannot terminate the generated script tag.
  configScript.textContent = `(${bootstrap.toString()})(${JSON.stringify(config).replaceAll('<', '\\u003c')}, ${JSON.stringify(location.origin)}, ${cameraState.toString()}, ${JSON.stringify(up)}, ${JSON.stringify(vfov)});`;
  source.querySelector('base')?.remove();
  const base = source.createElement('base');
  base.href = new URL('.', location.href).href;
  source.head.prepend(base);
  frame.srcdoc = '<!doctype html>\n' + source.documentElement.outerHTML;
  timeout = setTimeout(() => fail('Loading is taking longer than expected. Try again, or download the PLY to open it in another viewer.'), 180000);
}

start().catch(error => fail(error.message || 'The 3D reconstruction could not be loaded.'));
