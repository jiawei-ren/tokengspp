/* Matched six-view TokenGS and TokenGS++ models, in a shared physical frame. */
(() => {
  const element = (id) => document.getElementById(id);
  const sides = ["original", "update"];
  const frames = Object.fromEntries(sides.map((side) => [side, element(`compare-${side}`)]));
  const channel = "tokengspp-viewer";
  const manifestPath = "assets/tokengspp/model-comparison.json";
  const stage = element("compare").querySelector(".comparison-grid");
  let entries = [], selected, active = false, generation = 0;
  let failure = "", loadTimeout;
  let variant = "ssim", lastSide = "update";
  const ready = new Set();
  const latest = {};
  const finiteVector = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n) && Math.abs(n) < 1e6);
  const safeAsset = (path) => typeof path === "string" && /^assets\/tokengspp\/[A-Za-z0-9_./-]+$/.test(path) && !path.split("/").some((p) => p === "." || p === "..");
  const safePLY = (path) => safeAsset(path) && path.endsWith(".ply");
  const validCamera = (state) => state && finiteVector(state.position) && finiteVector(state.target) && finiteVector(state.up) && Number.isFinite(state.fov) && state.fov > 0 && state.fov < 180;
  const model = (side) => side === "original" ? selected?.original : selected?.variants?.[variant];
  const modelCamera = (entry) => {
    const c = entry?.initialView || entry?.view || entry;
    return { camera: c?.camera || c?.position, target: c?.target, up: c?.up || [0, 1, 0], fov: c?.fov };
  };
  function available(entry) {
    const c = modelCamera(entry);
    return safePLY(entry?.ply) && finiteVector(c.camera) && finiteVector(c.target) && finiteVector(c.up) && Number.isFinite(c.fov) && c.fov > 0 && c.fov < 180;
  }
  // Exported models already share an exact camera-derived frame. No estimated
  // registration or model-dependent camera transform is applied in the browser.
  function defaultCamera() {
    const c = modelCamera(model("update"));
    const [height, width] = model("update").resolution || selected.resolution || [256, 448];
    return { position: c.camera, target: c.target, up: c.up, fov: 2 * Math.atan(Math.tan(c.fov * Math.PI / 360) / (width / height)) * 180 / Math.PI };
  }
  function send(side, type, state) {
    frames[side].contentWindow?.postMessage({ channel, type, state }, location.origin);
  }
  function resetViews() {
    if (!active || ready.size !== 2) return;
    const state = defaultCamera();
    sides.forEach((side) => { latest[side] = state; send(side, "set-camera", state); });
    lastSide = "update";
  }
  function stop(message = failure) {
    failure = message;
    clearTimeout(loadTimeout);
    generation++;
    active = false;
    ready.clear();
    sides.forEach((side) => { frames[side].removeAttribute("src"); frames[side].hidden = true; });
    element("compare-reset").disabled = true;
    element("compare-linked").disabled = true;
    stage.setAttribute("aria-busy", "false");
    element("compare-load").hidden = !message;
    element("compare-load").disabled = !selected;
    element("compare-load").textContent = "Try again";
    element("compare-status").textContent = message || "The interactive views load automatically as you scroll here.";
  }
  function poster(side, path) {
    const image = element(`compare-${side}-poster`), placeholder = element(`compare-${side}-placeholder`);
    image.hidden = true;
    placeholder.hidden = false;
    image.onload = () => { image.hidden = false; placeholder.hidden = true; };
    image.onerror = () => { image.hidden = true; placeholder.hidden = false; placeholder.querySelector("small").textContent = "Preview unavailable · use the 3D viewer below"; };
    placeholder.querySelector("small").textContent = "Loading matched preview…";
    if (safeAsset(path)) { image.hidden = false; image.src = path; }
    else { image.removeAttribute("src"); placeholder.querySelector("small").textContent = "Use the 3D viewer below"; }
  }
  function choose(id, nextVariant = variant) {
    stop("");
    selected = entries.find((entry) => entry.id === id);
    variant = nextVariant === "lpips" ? "lpips" : "ssim";
    if (!selected || !available(model("original")) || !available(model("update"))) { selected = undefined; element("compare-load").disabled = true; return; }
    element("compare-scene").value = id;
    element("compare-variant").value = variant;
    element("compare-variant-label").textContent = `(${variant.toUpperCase()})`;
    sides.forEach((side) => {
      const entry = model(side), label = side === "original" ? "TokenGS" : `TokenGS++ (${variant.toUpperCase()})`;
      poster(side, entry.poster || entry.viewerPoster);
      const link = element(`compare-${side}-download`);
      link.hidden = false;
      link.href = entry.ply;
      link.download = `${selected.id}-${side === "original" ? "tokengs" : `tokengspp-${variant}`}-6view.ply`;
      link.setAttribute("aria-label", `Download ${label} ${selected.title} PLY`);
      frames[side].title = `${label} feed-forward comparison viewer for ${selected.title}`;
      element(`compare-${side}-poster`).alt = `${label}, ${selected.title}, matched source-frame ${selected.previewFrame ?? 26} viewpoint`;
    });
    element("compare-original-settings").textContent = "6 input views · 256 × 448 · Feed-forward · Released original architecture";
    element("compare-update-settings").textContent = `6 input views · 256 × 448 · Feed-forward · TokenGS++ (${variant.toUpperCase()})`;
    element("compare-status").textContent = "The interactive views load automatically. Drag or zoom in either view once ready.";
    element("compare-load").disabled = false;
    window.TokenGSViewers.refresh();
  }
  function start() {
    if (!selected || active || failure) return;
    generation++;
    active = true;
    ready.clear();
    element("compare-reset").disabled = true;
    element("compare-linked").disabled = true;
    element("compare-load").hidden = true;
    stage.setAttribute("aria-busy", "true");
    element("compare-status").textContent = "Loading both Gaussian reconstructions…";
    try {
      const state = defaultCamera();
      sides.forEach((side) => {
        const entry = model(side);
        const params = new URLSearchParams({ v: "20261209-4", file: entry.ply, label: side === "original" ? "TokenGS" : "TokenGS++", comparison: "1", id: `${side}-${generation}`, camera: state.position.join(","), target: state.target.join(","), up: state.up.join(","), fov: modelCamera(model("update")).fov });
        frames[side].hidden = false;
        frames[side].src = `pp-viewer.html?${params}`;
      });
      const loadingGeneration = generation;
      loadTimeout = setTimeout(() => {
        if (active && generation === loadingGeneration && ready.size !== 2)
          stop("Loading is taking longer than expected. Try again, or use the PLY downloads above.");
      }, 200000);
    } catch (error) {
      stop(error.message || "The comparison could not open. Try again, or use the PLY downloads above.");
    }
  }
  window.addEventListener("message", (event) => {
    if (!active || event.origin !== location.origin || event.data?.channel !== channel) return;
    const side = sides.find((side) => event.source === frames[side].contentWindow);
    if (!side || event.data.viewerId !== `${side}-${generation}`) return;
    const { type, state } = event.data;
    if (type === "ready") {
      ready.add(side);
      if (ready.size === 2) {
        clearTimeout(loadTimeout);
        stage.setAttribute("aria-busy", "false");
        element("compare-reset").disabled = false;
        element("compare-linked").disabled = false;
        resetViews();
        element("compare-status").textContent = "Drag or zoom either view. Linked cameras show the same physical viewpoint.";
      }
    } else if (type === "camera" && validCamera(state)) {
      latest[side] = state;
      lastSide = side;
      if (ready.size === 2 && element("compare-linked").checked) {
        const peer = side === "original" ? "update" : "original";
        latest[peer] = state;
        send(peer, "set-camera", state);
      }
    } else if (type === "error") {
      stop("One view could not load. Try again, or use the PLY downloads above.");
    }
  });
  element("compare-scene").addEventListener("change", (event) => choose(event.target.value));
  element("compare-variant").addEventListener("change", (event) => choose(selected?.id, event.target.value));
  element("compare-load").addEventListener("click", () => {
    failure = "";
    window.TokenGSViewers.retry("comparison");
  });
  element("compare-reset").addEventListener("click", resetViews);
  element("compare-linked").addEventListener("change", () => { if (element("compare-linked").checked && ready.size === 2) send(lastSide, "request-camera"); });
  window.TokenGSViewers.register("comparison", stage, {
    start, stop: () => stop(), available: () => Boolean(selected),
  });
  fetch(manifestPath).then(async (response) => {
    if (!response.ok) throw new Error("Matched model results are being prepared. Interactive views will appear when the assets are ready.");
    const manifest = await response.json();
    entries = (manifest.scenes || []).filter((entry) => available(entry.original) && available(entry.variants?.ssim) && available(entry.variants?.lpips));
    if (manifest.status === "pending" || !entries.length) throw new Error("Matched model results are being prepared. Interactive views will appear when the assets are ready.");
    const select = element("compare-scene");
    select.replaceChildren();
    entries.forEach((entry) => { const option = document.createElement("option"); option.value = entry.id; option.textContent = entry.title; select.append(option); });
    select.disabled = false;
    element("compare-variant").disabled = false;
    choose(entries[0].id);
  }).catch((error) => { element("compare-status").textContent = error.message; });
})();
