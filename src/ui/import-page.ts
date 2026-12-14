import { orbitFitDistance } from "./camera.ts";
import { PcbView } from "./pcb-view/view.ts";
import { importedPcbPackages, pcbToBoard, saveImportedPcb } from "./pcb-view/packages.ts";
import { PCB_SCOPE } from "./pcb-view/translations.ts";
import { PCB_LIMITS, type PcbDocument } from "../core/pcb.ts";
import { validateGltfAllocations } from "../importers/gltf-limits.ts";
import { validateBoard, type BoardPackage } from "../core/board.ts";
import { geometryToBoard } from "../importers/kicad-pcb.ts";
import { importerFor, importers, type ImportResult } from "../importers/index.ts";
import { sanitizeSvg } from "./board-view.ts";
import { $, download, esc } from "./dom.ts";
import { t } from "./i18n.ts";
import { icon } from "./icons.ts";
import { loadThree } from "./view3d.ts";
export function buildImport(el: HTMLElement, addBoard: (b: BoardPackage) => void) {
  el.innerHTML = `<div class="sb-doc"><h2>${t("Import")}</h2>
    <label class="sb-drop">${icon("import")}<b>${t("Choose a file to import")}</b><span>${importers.filter(i => i.status === "ready").map(i => esc(t(i.label))).join(" · ")}</span><input type="file" multiple class="sb-visually-hidden" data-import-file></label>
    <p class="sb-note">${t("Select PCB layers and drills together, or a fabrication ZIP.")} ${t(PCB_SCOPE)}</p>
    <div data-import-result></div>
    <details class="sb-importers-list"><summary>${t("Supported formats")}</summary><table class="sb-table sb-importers"><thead><tr><th>${t("Format")}</th><th>${t("Files")}</th></tr></thead><tbody>${importers.filter((i) => i.status === "ready").map((i) => `<tr><td>${esc(t(i.label))}<br><span class="sb-note">${esc(t(i.notes ?? ""))}</span></td><td><code>${esc(i.extensions.join(" "))}</code></td></tr>`).join("")}</tbody></table></details></div>`;
  const out = $(el, "[data-import-result]");
  let preview: PcbView | undefined;
  const showPcb = (doc:PcbDocument,existing?:BoardPackage) => {
    preview?.dispose();
    out.innerHTML=`<div class="sb-links"><button class="sb-btn sb-primary" data-save-pcb>${t("Save as board package")}</button><button class="sb-btn" data-download-pcb>${t("Download board package")}</button><button class="sb-btn" data-inspect-pcb>${t("Inspect PCB")}</button><output data-save-status aria-live="polite"></output></div><div class="pcb-import-preview"></div>`;
    preview=new PcbView($(out,".pcb-import-preview"),doc);
    let board=existing;
    $(out,"[data-download-pcb]").onclick=()=>{board??=pcbToBoard(doc);download(`${board.def.id}.board.json`,JSON.stringify(board),"application/json");};
    $(out,"[data-inspect-pcb]").onclick=async()=>{board??=pcbToBoard(doc);try{await saveImportedPcb(board);}catch{$(out,"[data-save-status]").textContent=t("Storage is unavailable or full.");}addBoard(board);document.dispatchEvent(new CustomEvent("siliconbench:inspect-pcb",{detail:board.def.id}));};
    $(out,"[data-save-pcb]").onclick=async()=>{board??=pcbToBoard(doc);try{await saveImportedPcb(board);addBoard(board);$(out,"[data-save-status]").textContent=t("Board package saved");}catch{$(out,"[data-save-status]").textContent=t("Storage is unavailable or full.");}};
  };
  document.addEventListener("siliconbench:open-pcb",event=>{const board=importedPcbPackages.get((event as CustomEvent<string>).detail);if(board?.pcbDocument)showPcb(board.pcbDocument,board);});
  $<HTMLInputElement>(el, "[data-import-file]").onchange = async (e) => {
    const files = [...((e.target as HTMLInputElement).files ?? [])];
    const f = files[0];
    if (!f) return;
    const imp = importerFor(f.name);
    try {
      if (!imp) throw new Error(`No importer for ${f.name}`);
      if(files.length>PCB_LIMITS.files || files.some(file=>file.size>PCB_LIMITS.bytes) || files.reduce((n,f)=>n+f.size,0)>PCB_LIMITS.totalBytes)throw Error(t("PCB import failed. Check the file format and input limits."));
      if(files.length>1 && !imp.importFiles)throw Error(t("PCB import failed. Check the file format and input limits."));
      const sources=await Promise.all(files.map(async file=>({name:file.name,data:await file.arrayBuffer()})));
      const r: ImportResult = files.length>1 ? await imp.importFiles!(sources) : await imp.import(sources[0]);
      preview?.dispose();preview=undefined;
      if (r.kind === "pcb-document") { showPcb(r.document); }
      else if (r.kind === "board-package" && r.board.pcbDocument) { showPcb(r.board.pcbDocument,r.board); }
      else if (r.kind === "board-geometry") {
        const g = r.geometry, id = f.name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "imported";
        const b = geometryToBoard(g, { id, name: f.name.replace(/\.[^.]+$/, "") });
        out.innerHTML = `<div class="sb-panel"><h3>${icon("board")}${t("Imported")} · ${esc(f.name)}</h3><p>${g.footprints.length} ${t("footprints")} · ${g.nets.length} ${t("nets")} · ${g.tracks.length} ${t("tracks")} · ${g.bbox[2].toFixed(1)} × ${g.bbox[3].toFixed(1)} mm</p><div class="sb-board-frame" style="position:relative;height:320px;border-radius:8px">${""}</div><div class="sb-links"><button class="sb-btn sb-primary" data-dl>${icon("download")}<span>board.json</span></button></div><ul class="sb-warnings">${validateBoard(b.def).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
        const frame = $(out, ".sb-board-frame");
        const art = sanitizeSvg(b.front);
        art.setAttribute("class", "sb-board");
        frame.appendChild(art);
        $(out, "[data-dl]").onclick = () => download(`${b.def.id}.board.json`, JSON.stringify(b), "application/json");
        if (!validateBoard(b.def).filter((x) => x !== "clock.pin is not set").length && b.def.components.length) addBoard(b);
      } else if (r.kind === "model3d") {
        const m = r.model, size = m.bbox ? m.bbox.max.map((v, i) => (v - m.bbox!.min[i]).toFixed(2)).join(" × ") : "—";
        out.innerHTML = `<div class="sb-panel"><h3>${icon("cube")}${t("Model loaded")} · ${esc(f.name)}</h3><p>${Number(m.meshes) || 0} ${t("meshes")} · ${Number(m.nodes) || 0} ${t("nodes")} · ${t("size")} ${esc(size)}</p><div class="sb-links"><button class="sb-btn" data-model-pause aria-pressed="false">${t("Pause rotation")}</button><button class="sb-btn" data-model-fit>${t("Fit to view")}</button></div><div class="sb-mini3d sb-import-model"></div></div>`;
        validateGltfAllocations(m.data);
        const box = $(out, ".sb-mini3d");
        const [THREE, { GLTFLoader }] = await Promise.all([loadThree(), import("three/examples/jsm/loaders/GLTFLoader.js")]);
        const manager = new THREE.LoadingManager();
        manager.setURLModifier((url) => (/^(data|blob):/.test(url) ? url : "data:,"));
        new GLTFLoader(manager).parse(m.data, "", (gltf) => {
          if (!box.isConnected) return;
          const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
          renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
          renderer.outputColorSpace = THREE.SRGBColorSpace;
          box.appendChild(renderer.domElement);
          const scene = new THREE.Scene();
          scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 2.5));
          const sun = new THREE.DirectionalLight(0xffffff, 2.5); sun.position.set(3, 6, 4); scene.add(sun);
          const bounds = new THREE.Box3().setFromObject(gltf.scene), c = bounds.getCenter(new THREE.Vector3()), s = bounds.getSize(new THREE.Vector3()).length() || 1;
          gltf.scene.position.sub(c);
          scene.add(gltf.scene);
          const cam = new THREE.PerspectiveCamera(35, 1.6, s / 100, s * 20);
          let a = 0.6, width = 0, height = 0, distance = 0, paused = false;
          const reduced = matchMedia("(prefers-reduced-motion: reduce)");
          const fit = () => {
            distance = orbitFitDistance(s / 2, cam.fov, cam.aspect);
            cam.far = distance + s * 2;
            cam.updateProjectionMatrix();
          };
          const pause = $(out, "[data-model-pause]");
          pause.onclick = () => {
            paused = !paused;
            pause.setAttribute("aria-pressed", String(paused));
            pause.textContent = t(paused ? "Resume rotation" : "Pause rotation");
          };
          $(out, "[data-model-fit]").onclick = () => { a = .6; fit(); };
          const draw = () => {
            if (!box.isConnected) { renderer.dispose(); return; }
            const w = box.clientWidth, hh = box.clientHeight;
            if (document.hidden || !w || !hh || !box.closest(".sb-visible")) { requestAnimationFrame(draw); return; }
            if (w !== width || hh !== height) {
              width = w; height = hh;
              renderer.setSize(w, hh, false);
              cam.aspect = w / hh;
              fit();
            }
            if (!paused && !reduced.matches) a += .006;
            const elevation = .43;
            cam.position.set(Math.sin(a) * Math.cos(elevation) * distance, Math.sin(elevation) * distance, Math.cos(a) * Math.cos(elevation) * distance);
            cam.lookAt(0, 0, 0);
            renderer.render(scene, cam);
            requestAnimationFrame(draw);
          };
          draw();
        }, (err) => { out.innerHTML += `<div class="sb-error">${esc(String(err))}</div>`; });
      } else if (r.kind === "netlist") {
        out.innerHTML = `<div class="sb-panel"><h3>${icon("chip")}${esc(f.name)}</h3><p>${r.text.split("\n").length} lines. ${t("Choose the netlist and its constraints file together.")}</p></div>`;
      }
    } catch (err) { out.innerHTML = `<div class="sb-error">${esc(t("PCB import failed. Check the file format and input limits."))}</div>`; console.error(err); }
  };
}

