import { monitorEventLoopDelay } from "node:perf_hooks";

const delay = monitorEventLoopDelay({ resolution: 10 });
delay.enable();
let started = process.cpuUsage();

process.on("message", (command) => {
  if (command === "start") {
    started = process.cpuUsage();
    delay.reset();
    process.send({ ready: true });
  } else if (command === "sample") {
    const { user, system } = process.cpuUsage(started);
    process.send({
      cpuMs: Math.round((user + system) / 1000),
      peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
      eventLoopP95Ms: Math.round(delay.percentile(95) / 1e6),
      eventLoopMaxMs: Math.round(delay.max / 1e6),
    });
  }
});
