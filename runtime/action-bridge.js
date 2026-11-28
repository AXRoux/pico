import { serveActionBridge } from "./peer-bridge.js";

serveActionBridge().catch((error) => {
  if (typeof document !== "undefined" && document.body) {
    document.body.textContent = `Pico Action Bridge error: ${error.message}`;
  }
});
