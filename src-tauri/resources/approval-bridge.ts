import fs from "node:fs";
import path from "node:path";
import { Settings, type ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry";

// Only this process's private filesystem channel can change the mode. No tool,
// slash command, transcript message, or dialog response is registered here.
export default function approvalBridge(api: ExtensionAPI) {
  let watching = false;
  api.on("session_start", () => {
    if (watching) return;
    const directory = process.env.OMP_GUI_APPROVAL_CONTROL;
    const definition = lookup("tools.approvalMode");
    if (!directory || !definition) return;
    const settings = Settings.instance;
    const initialMode = definition.get(settings);
    const restoreMode = initialMode === "yolo" ? "always-ask" : initialMode;
    const requestPath = path.join(directory, "request.json");
    const responsePath = path.join(directory, "response.json");
    let handled: string | undefined;
    const respond = () => {
      let request: unknown;
      try {
        request = JSON.parse(fs.readFileSync(requestPath, "utf8"));
      } catch {
        return;
      }
      if (!request || typeof request !== "object" || !("id" in request)
        || typeof request.id !== "string" || request.id === handled) return;
      handled = request.id;
      const enabled = "enabled" in request ? request.enabled : undefined;
      let response: object;
      try {
        if (enabled !== null && enabled !== undefined) {
          if (typeof enabled !== "boolean") throw new Error("Invalid approval request");
          // The registry's session override changes execute-time tier checks,
          // never tool/user prompt or deny policies, or restricted folders.
          definition.override(settings, enabled ? "yolo" : restoreMode);
        }
        const mode = definition.get(settings);
        response = { id: request.id, status: { enabled: mode === "yolo", mode } };
      } catch {
        response = { id: request.id, error: "approvalControl" };
      }
      try {
        const pending = path.join(directory, "response.next");
        fs.writeFileSync(pending, JSON.stringify(response), { mode: 0o600 });
        fs.renameSync(pending, responsePath);
      } catch {
        // The owner may have closed the process and removed its channel.
      }
    };
    watching = true;
    fs.watch(directory, { persistent: false }, (_event, name) => {
      if (name === "request.json") respond();
    }).on("error", () => {});
    respond();
  });
}
