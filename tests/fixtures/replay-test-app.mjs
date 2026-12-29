import { fork } from "node:child_process";
import { once } from "node:events";

export async function startReplayTestApp({ env = {}, execArgv = [], onLog = () => {} } = {}) {
  const app = fork("node_modules/next/dist/bin/next", ["start", "--hostname", "127.0.0.1", "--port", "0"], {
    env: { ...process.env, ...env }, execArgv, stdio: ["ignore", "pipe", "inherit", "ipc"], windowsHide: true,
  });
  async function stop() {
    if (app.pid && app.exitCode === null && app.signalCode === null) {
      const exited = once(app, "exit");
      app.kill();
      await exited;
    }
  }
  let pending = "";
  app.stdout.setEncoding("utf8");
  app.stdout.on("data", (chunk) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) onLog(line);
  });
  try {
    const baseUrl = await new Promise((resolve, reject) => {
      let output = "";
      const timeout = setTimeout(() => reject(new Error("Replay test app did not start.")), 15_000);
      app.once("error", (error) => { clearTimeout(timeout); reject(error); });
      app.once("exit", (code) => { clearTimeout(timeout); reject(new Error(`Replay test app exited with code ${code}.`)); });
      app.stdout.on("data", (chunk) => {
        output = (output + chunk).slice(-4_000);
        const url = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
        if (url && output.includes("Ready in")) {
          clearTimeout(timeout);
          resolve(url);
        }
      });
    });
    return { app, baseUrl, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
