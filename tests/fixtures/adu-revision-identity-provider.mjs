import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rmdir, unlink } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function startAduIdentityFixture(t, readerUrl, writerUrl) {
  const directory = await mkdtemp(join(tmpdir(), "amp-adu-idp-"));
  const cert = join(directory, "cert.pem");
  const key = join(directory, "key.pem");
  let provider;
  let app;
  t.after(async () => {
    if (app?.pid && app.exitCode === null && app.signalCode === null) {
      const exited = once(app, "exit");
      app.kill();
      await exited;
    }
    if (provider?.listening) {
      const closed = once(provider, "close");
      provider.close();
      provider.closeAllConnections();
      await closed;
    }
    for (const file of [key, cert]) {
      if (existsSync(file)) await unlink(file);
    }
    await rmdir(directory);
  });

  const gitOpenSsl = "C:/Program Files/Git/usr/bin/openssl.exe";
  const openssl = process.env.KNOWLEDGE_TEST_OPENSSL ?? (process.platform === "win32" && existsSync(gitOpenSsl) ? gitOpenSsl : "openssl");
  execFileSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1",
    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });

  const clientId = "amp-fixture";
  const clientSecret = randomUUID();
  const authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
  const accessTokens = new Map();
  let available = true;
  provider = createServer({ cert: await readFile(cert), key: await readFile(key) }, async (request, response) => {
    if (request.method !== "POST" || request.url !== "/introspect" || request.headers.authorization !== authorization) {
      response.writeHead(401).end();
      return;
    }
    if (!available) {
      response.writeHead(503).end();
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const form = new URLSearchParams(body);
    const claims = form.get("token_type_hint") === "access_token" && accessTokens.get(form.get("token"));
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(claims ?? { active: false }));
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  const issuer = `https://127.0.0.1:${provider.address().port}`;
  const audience = "amp-adu-revision-fixture";
  app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "0"], {
    env: {
      ...process.env,
      NODE_EXTRA_CA_CERTS: cert,
      KNOWLEDGE_DATABASE_URL: readerUrl.href,
      KNOWLEDGE_WRITE_DATABASE_URL: writerUrl.href,
      KNOWLEDGE_ADU_IDENTITY_MODE: "introspection",
      KNOWLEDGE_ADU_IDENTITY_ISSUER: issuer,
      KNOWLEDGE_ADU_IDENTITY_AUDIENCE: audience,
      KNOWLEDGE_ADU_IDENTITY_INTROSPECTION_URL: `${issuer}/introspect`,
      KNOWLEDGE_ADU_IDENTITY_CLIENT_ID: clientId,
      KNOWLEDGE_ADU_IDENTITY_CLIENT_SECRET: clientSecret,
    },
    windowsHide: true,
  });
  const baseUrl = await new Promise((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(() => reject(new Error(`Identity test app did not start. ${output}`)), 15_000);
    app.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    app.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Identity test app exited with code ${code}. ${output}`));
    });
    app.stderr.on("data", (data) => { output = (output + data).slice(-4_000); });
    app.stdout.on("data", (data) => {
      output = (output + data).slice(-4_000);
      const local = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
      if (local && output.includes("Ready in")) {
        clearTimeout(timeout);
        resolve(new URL(local));
      }
    });
  });
  return {
    issuer,
    baseUrl,
    issue(subject, overrides) {
      const token = Array.from({ length: 16 }, () => randomUUID()).join(".");
      accessTokens.set(token, { active: true, iss: issuer, aud: [audience], sub: subject, token_type: "Bearer",
        exp: Math.floor(Date.now() / 1000) + 600, scope: "adu:revisions", ...overrides });
      return token;
    },
    revoke(token) { accessTokens.delete(token); },
    setAvailable(value) { available = value; },
  };
}
