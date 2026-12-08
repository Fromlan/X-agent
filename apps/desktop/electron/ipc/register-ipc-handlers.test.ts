/** Exercise the assembled handler table so omitted registrars and sender bypasses fail CI. */
import { afterEach, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../shared/ipc-channels";
import { registerIpcHandlers, type RegisterIpcDeps } from "./register-ipc-handlers";
import { resetIpcSenderGuard } from "./register-ipc";
import { configureDiagnosticState } from "../boot/diagnostics";

vi.mock("electron", () => ({ app: { getVersion: () => "test" }, dialog: {}, shell: {} }));

afterEach(() => {
  resetIpcSenderGuard();
  configureDiagnosticState(null);
  vi.restoreAllMocks();
});

it("registers each channel once and rejects an unknown sender before dispatch", async () => {
  const handle = vi.fn();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  registerIpcHandlers({
    ipcMain: { handle },
    getMainWindow: () => null,
    orchestration: {},
    godotConnection: {},
  } as unknown as RegisterIpcDeps);
  expect(handle.mock.calls.map(([name]) => name).sort()).toEqual(Object.keys(IPC_CHANNELS).sort());
  for (const [channel, dispatch] of handle.mock.calls) {
    await expect(dispatch({})).rejects.toMatchObject({ __senderUntrusted: true, channel });
  }
});
