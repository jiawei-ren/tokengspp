/* Curated qualitative examples are kept separate from original-paper assets. */
const byId = (id) => document.getElementById(id);
const photographicScenes = new WeakSet();
let selectedScene;
let selectedLong;
let sceneViewerSequence = 0;
let activeSceneViewerId = null;
let sceneLoadTimeout;
let sceneFailure = "";
let sceneViewerReady = false;
let selectedInputIndex = 0;
let selectedInputCamera = null;
let longViewerSequence = 0;
let activeLongViewerId = null;
let longLoadTimeout;
let longFailure = "";

// Load each approaching viewer independently, including multiple visible grids
// on tall displays. Release offscreen contexts and reload them on return.
window.TokenGSViewers = (() => {
  const viewers = new Map();
  let scheduled = false;
  const margin = 240;
  function approaching(viewer) {
    const rect = viewer.element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom >= -margin && rect.top <= window.innerHeight + margin;
  }
  function update() {
    scheduled = false;
    viewers.forEach(viewer => {
      if (!document.hidden && viewer.available() && approaching(viewer)) {
        viewer.engaged = true;
        viewer.start();
      } else if (viewer.engaged) {
        viewer.engaged = false;
        viewer.stop();
      }
    });
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(update);
  }
  const observer = new IntersectionObserver(schedule, { rootMargin: `${margin}px 0px`, threshold: 0 });
  window.addEventListener("resize", schedule, { passive: true });
  document.addEventListener("visibilitychange", schedule);
  return {
    register(owner, element, handlers) {
      viewers.set(owner, { element, engaged: false, ...handlers });
      observer.observe(element);
      schedule();
    },
    refresh: schedule,
    retry(owner) {
      const viewer = viewers.get(owner);
      if (!document.hidden && viewer?.available() && approaching(viewer)) {
        viewer.engaged = true;
        viewer.start();
      }
    },
  };
})();

function assetPath(path) {
  if (
    typeof path !== "string" ||
    !/^assets\/tokengspp\/[A-Za-z0-9_./-]+$/.test(path) ||
    path.split("/").some((part) => part === ".." || part === ".")
  )
    return null;
  return path;
}

function viewerURL(scene, viewerId) {
  const file = assetPath(scene.ply);
  if (!file) throw new Error("The interactive scene asset is unavailable.");
  const query = new URLSearchParams({ file, label: photographicScenes.has(scene) ? "TokenGS++" : "Experimental 8-view demo", v: "20261209-5" });
  if (viewerId) query.set("id", viewerId);
  if (Array.isArray(scene.camera)) query.set("camera", scene.camera.join(","));
  if (Array.isArray(scene.target)) query.set("target", scene.target.join(","));
  if (Array.isArray(scene.up)) query.set("up", scene.up.join(","));
  if (scene.fov) query.set("fov", scene.fov);
  const verticalFov = scene.verticalFov ?? (photographicScenes.has(scene) ? scene.fov : null);
  if (verticalFov) query.set("vfov", verticalFov);
  return `pp-viewer.html?${query}`;
}

function setImage(element, path, alt) {
  const safe = assetPath(path);
  if (!safe) {
    element.hidden = true;
    return;
  }
  element.hidden = false;
  element.src = safe;
  element.alt = alt;
}

function settings(scene) {
  const parts = ["Experimental 8-view demo + stitching"];
  if (scene.inputViews) parts.push(`${scene.inputViews} selected views`);
  if (scene.chunkCount)
    parts.push(
      `${scene.chunkCount} ${scene.chunkCount === 1 ? "chunk" : "chunks"}`,
    );
  if (Number.isFinite(scene.steps))
    parts.push(
      scene.steps === 0 ? "feed-forward" : `${scene.steps} tuning steps`,
    );
  return parts.join(" · ");
}

function downloadLink(element, scene) {
  const path = assetPath(scene.ply);
  element.hidden = !path;
  if (path) {
    element.href = path;
    const number = String(scene.id || "").match(/\d+$/)?.[0];
    element.setAttribute("download", photographicScenes.has(scene)
      ? `tokengspp-scene-${number || "reconstruction"}.ply` : "");
    element.setAttribute("aria-label", `Download ${scene.title} Gaussian PLY`);
  }
}

function resetSceneViewer(message = sceneFailure) {
  sceneFailure = message;
  const viewer = byId("scene-viewer");
  const restoreFocus = document.activeElement === viewer;
  clearTimeout(sceneLoadTimeout);
  activeSceneViewerId = null;
  sceneViewerReady = false;
  viewer.removeAttribute("src");
  viewer.hidden = true;
  byId("scene-stage").setAttribute("aria-busy", "false");
  byId("scene-start").hidden = !message;
  const button = byId("load-scene");
  button.hidden = !message;
  button.disabled = !assetPath(selectedScene?.ply);
  button.textContent = "Try again";
  const hint = byId("scene-start").querySelector(".stage-hint");
  hint.setAttribute("role", "status");
  hint.textContent = message;
  if (restoreFocus && message && !button.disabled) button.focus({ preventScroll: true });
}

function updateInputSelection() {
  byId("scene-photo-strip").querySelectorAll("button").forEach(button => {
    button.setAttribute("aria-pressed", String(Number(button.dataset.inputIndex) === selectedInputIndex));
  });
}

function applySelectedInputCamera() {
  if (!sceneViewerReady || !activeSceneViewerId || !selectedInputCamera) return;
  byId("scene-viewer").contentWindow?.postMessage({
    channel: "tokengspp-viewer", type: "set-camera", state: selectedInputCamera,
  }, location.origin);
}

function selectInputCamera(index) {
  const camera = selectedScene?.inputCameras?.[index];
  if (!photographicScenes.has(selectedScene) || !camera) return;
  const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  if (!vector(camera.position) || !vector(camera.target) || !vector(camera.up)
      || !Number.isFinite(camera.fov) || camera.fov <= 1 || camera.fov >= 179) return;
  selectedInputIndex = index;
  selectedInputCamera = {
    position: camera.position.slice(), target: camera.target.slice(),
    up: camera.up.slice(), fov: camera.fov,
  };
  updateInputSelection();
  applySelectedInputCamera();
  window.TokenGSViewers.refresh();
}

function selectScene(scene) {
  selectedScene = scene;
  selectedInputIndex = 0;
  selectedInputCamera = null;
  const photographic = photographicScenes.has(scene);
  const photos = photographic && Array.isArray(scene.inputPhotos)
    ? scene.inputPhotos.map((path, index) => ({path: assetPath(path), index})).filter(photo => photo.path) : [];
  resetSceneViewer("");
  setImage(
    byId("scene-poster"),
    scene.poster,
    photographic ? `${scene.title}: TokenGS++ reconstruction`
      : `${scene.title}, rendered with Experimental 8-view demo + stitching`,
  );
  byId("scene-title").textContent = scene.title;
  byId("scene-description").textContent = photographic
    ? `${scene.inputViews} input ${scene.inputViews === 1 ? "image" : "images"}.`
    : scene.description ? `${scene.description} ${settings(scene)}.` : `${settings(scene)}.`;
  byId("scene-viewer").title = photographic
    ? `${scene.title}: interactive TokenGS++ reconstruction`
    : `${scene.title}: interactive stitched Gaussian reconstruction`;
  byId("load-scene").disabled = !assetPath(scene.ply);
  downloadLink(byId("scene-download"), scene);
  byId("input-details").hidden = !assetPath(scene.inputs) && !photos.length;
  byId("input-details").open = false;
  setImage(
    byId("scene-inputs"),
    scene.inputs,
    `${scene.title}: selected posed input views`,
  );
  const photoStrip = byId("scene-photo-strip");
  photoStrip.setAttribute("role", "group");
  photoStrip.setAttribute("aria-label", "Select an input photograph to view from its camera");
  photoStrip.replaceChildren(...photos.map(({path, index}) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.inputIndex = String(index);
    button.setAttribute("aria-label", `View ${scene.title} from input camera ${index + 1}`);
    button.setAttribute("aria-pressed", String(index === 0));
    const image = document.createElement("img");
    image.src = path;
    image.alt = `${scene.title}: input photograph ${index + 1}`;
    image.loading = "lazy";
    image.decoding = "async";
    image.width = image.height = 512;
    const label = document.createElement("span");
    label.textContent = `Input ${index + 1}`;
    button.append(image, label);
    button.addEventListener("click", () => selectInputCamera(index));
    return button;
  }));
  photoStrip.hidden = !photos.length;
  document
    .querySelectorAll(".scene-choice")
    .forEach((button) =>
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.sceneId === scene.id),
      ),
    );
  window.TokenGSViewers.refresh();
}

function addSceneChoice(scene, index, list) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "scene-choice";
  button.dataset.sceneId = scene.id;
  button.setAttribute("aria-pressed", "false");
  button.setAttribute("aria-label", `Select ${scene.title}`);
  const image = document.createElement("img");
  image.loading = "lazy";
  setImage(image, scene.poster, "");
  const text = document.createElement("span");
  const title = document.createElement("strong");
  title.textContent = scene.title;
  const subtitle = document.createElement("small");
  subtitle.textContent = photographicScenes.has(scene)
    ? `${scene.inputViews} input ${scene.inputViews === 1 ? "image" : "images"}`
    : scene.subtitle || `${String(index + 1).padStart(2, "0")} / ${scene.inputViews || 8} input views`;
  text.append(title, subtitle);
  button.append(image, text);
  button.addEventListener("click", () => selectScene(scene));
  list.append(button);
}

function resetLongViewer(message = longFailure) {
  longFailure = message;
  const viewer = byId("long-viewer");
  const restoreFocus = document.activeElement === viewer;
  clearTimeout(longLoadTimeout);
  activeLongViewerId = null;
  viewer.removeAttribute("src");
  viewer.hidden = true;
  byId("long-stage").setAttribute("aria-busy", "false");
  byId("long-start").hidden = !message;
  const button = byId("load-long-scene");
  button.hidden = !message;
  button.disabled = !assetPath(selectedLong?.ply);
  button.textContent = "Try again";
  if (selectedLong)
    button.setAttribute(
      "aria-label",
      `Try again: ${selectedLong.title} in 3D`,
    );
  const hint = byId("long-start").querySelector(".stage-hint");
  if (hint) {
    hint.setAttribute("role", "status");
    hint.textContent = message;
  }
  if (restoreFocus && message && !button.disabled) button.focus({ preventScroll: true });
}

const referenceVideo = byId("long-input-video");
const referenceCover = byId("long-input-play");

function showReferenceCover(label) {
  referenceCover.querySelector("span").textContent = label;
  referenceCover.hidden = false;
  referenceVideo.inert = true;
}

function showReferenceError() {
  referenceCover.removeAttribute("aria-busy");
  showReferenceCover("Retry input video");
}

referenceCover.addEventListener("click", async () => {
  if (referenceCover.hasAttribute("aria-busy")) return;
  const scene = selectedLong;
  referenceCover.setAttribute("aria-busy", "true");
  showReferenceCover("Loading video…");
  try {
    if (referenceVideo.error) referenceVideo.load();
    await referenceVideo.play();
  } catch (error) {
    if (selectedLong === scene && error.name !== "AbortError") showReferenceError();
  }
});

referenceVideo.addEventListener("error", () => {
  if (referenceVideo.error && referenceVideo.hasAttribute("src")) showReferenceError();
});
referenceVideo.addEventListener("playing", () => {
  const scene = selectedLong;
  const reveal = () => {
    if (selectedLong !== scene || referenceVideo.paused || referenceVideo.error) return;
    const moveFocus = document.activeElement === referenceCover;
    referenceVideo.inert = false;
    referenceCover.hidden = true;
    referenceCover.removeAttribute("aria-busy");
    if (moveFocus) referenceVideo.focus({ preventScroll: true });
  };
  if (referenceVideo.requestVideoFrameCallback) referenceVideo.requestVideoFrameCallback(reveal);
  else reveal();
});

function selectLong(scene) {
  if (scene === selectedLong) return;
  selectedLong = scene;
  resetLongViewer("");
  setImage(
    byId("long-poster"),
    scene.poster,
    `${scene.title}: stitched Gaussian reconstruction`,
  );
  byId("long-viewer").title = `${scene.title}: interactive stitched Gaussian reconstruction`;
  byId("long-scene-title").textContent = scene.title;
  byId("long-description").textContent = scene.description || settings(scene);
  byId("load-long-scene").disabled = !assetPath(scene.ply);
  byId("load-long-scene").setAttribute("aria-label", `Try again: ${scene.title} in 3D`);
  byId("load-long-scene").setAttribute("aria-controls", "long-viewer");
  downloadLink(byId("long-download"), scene);
  const inputPath = assetPath(scene.inputVideo);
  const inputPoster = assetPath(scene.inputVideoPoster);
  referenceVideo.pause();
  referenceVideo.preload = "none";
  referenceCover.removeAttribute("aria-busy");
  byId("long-reference").hidden = !inputPath;
  const poster = byId("long-input-cover-image");
  poster.hidden = !inputPoster;
  if (inputPoster) {
    poster.src = `${inputPoster}?v=${scene.inputVideoProvenance?.poster?.sha256?.slice(0, 12) || "1"}`;
    referenceVideo.poster = poster.src;
  } else referenceVideo.removeAttribute("poster");
  if (inputPath) {
    const start = scene.inputVideoStartSeconds;
    const fragment = Number.isFinite(start) && start > 0 ? `#t=${start}` : "";
    const version = scene.inputVideoProvenance?.assetSha256?.slice(0, 12) || "1";
    referenceVideo.src = `${inputPath}?v=${version}${fragment}`;
    referenceVideo.setAttribute("aria-label", `${scene.title} input video`);
    showReferenceCover("Play input video");
  } else {
    referenceVideo.removeAttribute("src");
    referenceVideo.load();
  }
  document
    .querySelectorAll(".long-choice")
    .forEach((button) =>
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.sceneId === scene.id),
      ),
    );
  const facts = [
    ["Selected input views", scene.inputViews],
    ["Reconstruction chunks", scene.chunkCount],
    ["Checkpoint training views", 8],
    ["Model resolution · H × W", "512 × 896"],
  ];
  byId("long-facts").replaceChildren();
  facts.forEach(([label, value]) => {
    const item = document.createElement("div");
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = label;
    detail.textContent = value ?? "—";
    item.append(term, detail);
    byId("long-facts").append(item);
  });
  window.TokenGSViewers.refresh();
}

function startSceneViewer() {
  if (!selectedScene || !assetPath(selectedScene.ply) || activeSceneViewerId || sceneFailure) return;
  const viewer = byId("scene-viewer");
  const viewerId = `scene-${++sceneViewerSequence}`;
  try {
    const url = viewerURL(selectedScene, viewerId);
    activeSceneViewerId = viewerId;
    byId("scene-stage").setAttribute("aria-busy", "true");
    byId("load-scene").disabled = true;
    byId("load-scene").hidden = true;
    byId("scene-start").hidden = true;
    viewer.src = url;
    viewer.hidden = false;
    sceneLoadTimeout = setTimeout(() => {
      if (activeSceneViewerId === viewerId)
        resetSceneViewer("Loading is taking longer than expected. Try again, or download the PLY.");
    }, 200000);
  } catch (error) {
    resetSceneViewer(error.message || "The 3D scene could not open. Please try again.");
  }
}
function startLongViewer() {
  if (!selectedLong || !assetPath(selectedLong.ply) || activeLongViewerId || longFailure) return;
  const viewer = byId("long-viewer");
  const viewerId = `long-${++longViewerSequence}`;
  try {
    const url = viewerURL(selectedLong, viewerId);
    activeLongViewerId = viewerId;
    byId("long-stage").setAttribute("aria-busy", "true");
    viewer.inert = true;
    byId("load-long-scene").disabled = true;
    byId("load-long-scene").hidden = true;
    byId("long-start").hidden = true;
    viewer.src = url;
    viewer.hidden = false;
    // The embedded viewer reports progress and renderer failures. Also recover
    // if its document or script never loads and cannot send a status message.
    longLoadTimeout = setTimeout(() => {
      if (activeLongViewerId === viewerId)
        resetLongViewer("Loading is taking longer than expected. Try again, or download the PLY.");
    }, 200000);
  } catch (error) {
    resetLongViewer(error.message || "The 3D scene could not open. Please try again.");
  }
}
byId("load-scene").addEventListener("click", () => {
  sceneFailure = "";
  window.TokenGSViewers.retry("single");
});
byId("load-long-scene").addEventListener("click", () => {
  longFailure = "";
  window.TokenGSViewers.retry("long");
});
window.TokenGSViewers.register("single", byId("scene-stage"), {
  start: startSceneViewer, stop: () => resetSceneViewer(),
  available: () => Boolean(assetPath(selectedScene?.ply)),
});
window.TokenGSViewers.register("long", byId("long-stage"), {
  start: startLongViewer, stop: () => resetLongViewer(),
  available: () => Boolean(assetPath(selectedLong?.ply)),
});
// Buffer only the selected clip, as its reference pane approaches the viewport.
window.TokenGSViewers.register("reference", byId("long-reference"), {
  start: () => { referenceVideo.preload = "auto"; },
  stop: () => { referenceVideo.preload = "none"; },
  available: () => Boolean(assetPath(selectedLong?.inputVideo)),
});

window.addEventListener("message", (event) => {
  if (
    event.origin === location.origin &&
    event.source === byId("scene-viewer").contentWindow &&
    event.data?.channel === "tokengspp-viewer" &&
    activeSceneViewerId &&
    event.data.viewerId === activeSceneViewerId
  ) {
    if (event.data.type === "ready") {
      clearTimeout(sceneLoadTimeout);
      sceneViewerReady = true;
      byId("scene-stage").setAttribute("aria-busy", "false");
      applySelectedInputCamera();
    } else if (event.data.type === "reset") {
      selectedInputIndex = 0;
      selectedInputCamera = null;
      updateInputSelection();
    } else if (event.data.type === "error") {
      resetSceneViewer(
        typeof event.data.message === "string" && event.data.message
          ? event.data.message
          : "The 3D scene could not load. Try again, or download the PLY.",
      );
    }
    return;
  }
  if (
    event.origin !== location.origin ||
    event.source !== byId("long-viewer").contentWindow ||
    event.data?.channel !== "tokengspp-viewer" ||
    !activeLongViewerId ||
    event.data.viewerId !== activeLongViewerId
  ) return;
  if (event.data.type === "ready") {
    clearTimeout(longLoadTimeout);
    byId("long-stage").setAttribute("aria-busy", "false");
    byId("long-viewer").inert = false;
  } else if (event.data.type === "error") {
    resetLongViewer(
      typeof event.data.message === "string" && event.data.message
        ? event.data.message
        : "The 3D scene could not load. Try again, or download the PLY.",
    );
  }
});

const sectionObserver = new IntersectionObserver(
  (entries) =>
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const links = [...document.querySelectorAll(".section-nav a")];
      const section = entry.target.id;
      if (!links.some((link) => link.hash === `#${section}`)) return;
      links.forEach((link) => {
        const active = link.hash === `#${section}`;
        link.classList.toggle("active", active);
        if (active) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      });
    }),
  { rootMargin: "-10% 0px -65% 0px" },
);
document
  .querySelectorAll("section[id]")
  .forEach((section) => sectionObserver.observe(section));

async function initialize() {
  const response = await fetch("assets/tokengspp/showcase.json");
  if (!response.ok)
    throw new Error("The example gallery is temporarily unavailable.");
  const data = await response.json();
  const scenes = Array.isArray(data.dl3dv) ? data.dl3dv : [];
  const photoScenes = Array.isArray(data.querysplat) ? data.querysplat : [];
  const longScenes = Array.isArray(data.long) ? data.long : [];
  scenes.forEach((scene, index) => addSceneChoice(scene, index, byId("scene-list")));
  photoScenes.forEach((scene, index) => {
    photographicScenes.add(scene);
    addSceneChoice(scene, index, byId("querysplat-list"));
  });
  byId("scene-count").textContent = `${scenes.length} SCENES`;
  const firstScene = scenes[0] ?? photoScenes[0];
  if (firstScene) selectScene(firstScene);
  if (data.dl3dvNote) byId("dl3dv-note").textContent = data.dl3dvNote;
  longScenes.forEach((scene) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "long-choice";
    button.dataset.sceneId = scene.id;
    button.textContent = scene.title;
    button.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-controls", "long-stage");
    button.addEventListener("click", () => selectLong(scene));
    byId("long-selector").append(button);
  });
  if (longScenes.length) {
    const requestedLong = new URLSearchParams(location.search).get("long");
    selectLong(longScenes.find(scene => scene.id === requestedLong) ?? longScenes[0]);
  }
}

initialize().catch((error) => {
  byId("scene-description").textContent = error.message;
  byId("long-description").textContent = error.message;
});

