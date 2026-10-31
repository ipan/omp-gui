import { Settings } from "@oh-my-pi/pi-coding-agent";
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry";

// This extension is loaded only in the short-lived, explicit-only settings
// subprocess. The credential travels in an RPC UI response, never argv/env.
const INPUT_TITLE = "OMP GUI confidential credential input";
export default function credentialBridge(api: any) {
  api.on("session_start", async (_event: unknown, context: any) => {
    const finish = (result: object) => context.ui.notify(JSON.stringify({ type: "omp_gui_credential_result", ...result }));
    try {
      const key = process.env.OMP_GUI_SETTING_KEY;
      const definition = key ? lookup(key) : undefined;
      if (!definition?.isCredential || definition.type !== "string") {
        finish({ ok: false });
        return;
      }
      const value = await context.ui.input(INPUT_TITLE, undefined, { secret: true });
      if (value === undefined) {
        finish({ ok: false });
        return;
      }
      const store = await Settings.init();
      definition.set(store, value);
      await store.flush();
      const source = definition.provenance(store);
      const overriddenBy = source === "env" ? definition.envName : ["project", "overlay", "runtime"].includes(source) ? source : undefined;
      finish({ ok: true, ...(overriddenBy ? { overriddenBy } : {}) });
    } catch {
      // Registry validation and persistence errors may contain private values.
      // Return failure without reflecting them into GUI output or logs.
      finish({ ok: false });
    }
  });
}
