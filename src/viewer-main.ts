import "./ui/styles.css";
import { readEmbedded } from "./core/loader.ts";
import { bootViewer } from "./ui/viewer-boot.ts";
import { diagnostic } from "./ui/diagnostics.ts";

void readEmbedded().then(data => bootViewer(data ?? {})).catch(error => { document.body.textContent = diagnostic(error); });
