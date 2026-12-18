import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import http from "node:http";
import { gzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Kioku } from "../src/core/kioku.ts";
import { Devices } from "../src/server/devices.ts";
import { loadOrCreateCompanionKey, loadOrCreateKey } from "../src/server/key.ts";
import { startServer } from "../src/server/server.ts";
import { extractCommitFromTarGz, readBuildInfo } from "../src/server/build-info.ts";
import { INSTALL_STEPS, installProgress, parseCommitsAtom, UpdateManager, type UpdateRunner } from "../src/server/updates.ts";
import { WEB, browserSkip, launch, until } from "./cdp.ts";
import { tmpVault } from "./helpers.ts";

const SHA_OLD = "1111111111111111111111111111111111111111";
const SHA_NEW = "2222222222222222222222222222222222222222";

function makePaxTarGz(commentSha?: string): Buffer {
  const blocks: Buffer[] = [];
  if (commentSha) {
    const payload = `52 comment=${commentSha}\n`;
    const hdr = Buffer.alloc(512, 0);
    hdr.write("pax_global_header", 0);
    hdr.write("0000666\0", 100);
    hdr.write(payload.length.toString(8).padStart(11, "0") + "\0", 124);
    hdr.write("g", 156);
    hdr.write("ustar\0", 257);
    hdr.write("00", 263);
    blocks.push(hdr);
    const data = Buffer.alloc(512, 0);
    data.write(payload, 0);
    blocks.push(data);
  }
  const fileHdr = Buffer.alloc(512, 0);
  fileHdr.write("kioku-main/README.md", 0);
  fileHdr.write("0", 124);
  fileHdr.write("0", 156);
  blocks.push(fileHdr, Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

const ATOM_SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Recent Commits to kioku:main</title>
  <entry>
    <id>tag:github.com,2008:Grit::Commit/${SHA_NEW}</id>
    <link type="text/html" rel="alternate" href="https://github.com/EzequielMenor/kioku/commit/${SHA_NEW}"/>
    <title>
        feat: mejoras en Kio &amp; &quot;actualizador&quot;
    </title>
    <updated>2026-11-15T19:00:00Z</updated>
  </entry>
</feed>`;

test("extractCommitFromTarGz lee el SHA del pax_global_header y devuelve null si no existe", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kioku-tar-"));
  try {
    const withSha = path.join(dir, "with.tar.gz");
    writeFileSync(withSha, makePaxTarGz(SHA_NEW));
    assert.equal(extractCommitFromTarGz(withSha), SHA_NEW);

    const noSha = path.join(dir, "plain.tar.gz");
    writeFileSync(noSha, makePaxTarGz());
    assert.equal(extractCommitFromTarGz(noSha), null);

    const missing = path.join(dir, "missing.tar.gz");
    assert.equal(extractCommitFromTarGz(missing), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readBuildInfo lee build-info.json cuando existe o resuelve .git/HEAD y packed-refs", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kioku-binfo-"));
  try {
    const appDir = path.join(dir, "app");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, "package.json"), JSON.stringify({ name: "kioku", version: "0.8.0" }));
    writeFileSync(path.join(appDir, "build-info.json"), JSON.stringify({
      version: "0.8.0", commit: SHA_OLD, ref: "main", repo: "EzequielMenor/kioku", channel: "macos-app", installedAt: "2026-11-15T18:00:00Z",
    }));
    const stamped = readBuildInfo(appDir, { inDocker: false });
    assert.equal(stamped.commit, SHA_OLD);
    assert.equal(stamped.shortCommit, SHA_OLD.slice(0, 7));
    assert.equal(stamped.channel, "macos-app");
    assert.equal(stamped.version, "0.8.0");

    const gitDir = path.join(dir, "gitrepo");
    mkdirSync(path.join(gitDir, ".git", "refs", "heads"), { recursive: true });
    writeFileSync(path.join(gitDir, "package.json"), JSON.stringify({ name: "kioku", version: "0.8.1" }));
    writeFileSync(path.join(gitDir, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(path.join(gitDir, ".git", "packed-refs"), `${SHA_NEW} refs/heads/main\n`);
    const gitInfo = readBuildInfo(gitDir, { inDocker: false });
    assert.equal(gitInfo.channel, "git");
    assert.equal(gitInfo.commit, SHA_NEW);
    assert.equal(gitInfo.version, "0.8.1");

    // Worktree: .git es un fichero con gitdir y commondir apuntando al repositorio base.
    const commonGit = path.join(dir, "common.git");
    const wtGit = path.join(commonGit, "worktrees", "rama");
    const wtDir = path.join(dir, "worktree");
    mkdirSync(path.join(commonGit, "refs", "heads"), { recursive: true });
    mkdirSync(wtGit, { recursive: true });
    mkdirSync(wtDir, { recursive: true });
    writeFileSync(path.join(commonGit, "refs", "heads", "main"), `${SHA_OLD}\n`);
    writeFileSync(path.join(wtGit, "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(path.join(wtGit, "commondir"), "../..\n");
    writeFileSync(path.join(wtDir, ".git"), `gitdir: ${wtGit}\n`);
    writeFileSync(path.join(wtDir, "package.json"), JSON.stringify({ name: "kioku", version: "0.8.2" }));
    const wtInfo = readBuildInfo(wtDir, { inDocker: false });
    assert.equal(wtInfo.channel, "git");
    assert.equal(wtInfo.commit, SHA_OLD);
    assert.equal(wtInfo.ref, "main");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseCommitsAtom extrae sha, titulo desenmascarado, fecha y url del feed de GitHub", () => {
  const parsed = parseCommitsAtom(ATOM_SAMPLE);
  assert.deepEqual(parsed, {
    commit: SHA_NEW,
    shortCommit: SHA_NEW.slice(0, 7),
    title: 'feat: mejoras en Kio & "actualizador"',
    date: "2026-11-15T19:00:00Z",
    url: `https://github.com/EzequielMenor/kioku/commit/${SHA_NEW}`,
  });
  assert.throws(() => parseCommitsAtom("<feed></feed>"), /No se encontró/);
});

test("UpdateManager detecta actualizaciones, respeta caché TTL y ejecuta instalación con reinicio", async () => {
  const { root, cleanup } = tmpVault();
  const appRoot = path.join(root, "fake-app");
  mkdirSync(appRoot, { recursive: true });
  writeFileSync(path.join(appRoot, "build-info.json"), JSON.stringify({
    version: "0.8.0", commit: SHA_OLD, ref: "main", repo: "EzequielMenor/kioku", channel: "linux-install", installDir: appRoot, binDir: path.join(root, "bin"), installedAt: "2026-11-15T10:00:00Z",
  }));

  let fetches = 0;
  let clock = 1_000_000;
  const runCalls: { args: string[]; env: Record<string, string | undefined> }[] = [];
  let restarted = 0;
  const runner: UpdateRunner = async (req) => {
    runCalls.push({ args: req.args, env: req.env });
    return { ok: true };
  };

  try {
    const mgr = new UpdateManager({
      home: root,
      appRoot,
      now: () => clock,
      cacheTtlMs: 60_000,
      fetcher: async () => {
        fetches++;
        return new Response(ATOM_SAMPLE, { status: 200, headers: { "content-type": "application/atom+xml" } });
      },
      runner,
      onRestart: () => { restarted++; },
      restartDelayMs: 0,
    });

    const first = await mgr.checkNow();
    assert.equal(fetches, 1);
    assert.equal(first.updateAvailable, true);
    assert.equal(first.installed.commit, SHA_OLD);
    assert.equal(first.latest?.commit, SHA_NEW);
    assert.equal(first.canAutoUpdate, true);

    // Dentro de TTL, status() no vuelve a llamar a la red.
    clock += 10_000;
    const cached = await mgr.status();
    assert.equal(fetches, 1);
    assert.equal(cached.updateAvailable, true);

    // Al expirar TTL, status() sí refresca en primer plano/síncrono o queda actualizado tras esperar check.
    clock += 120_000;
    await mgr.status();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fetches, 2);

    // Instalación con éxito: llama runner con env seguro y dispara onRestart.
    await mgr.startInstall();
    await mgr.waitIdle();
    assert.equal(runCalls.length, 1);
    assert.equal(runCalls[0].env.KIOKU_INSTALL_YES, "1");
    assert.equal(runCalls[0].env.KIOKU_INSTALL_NO_OPEN, "1");
    assert.equal(runCalls[0].env.KIOKU_INSTALL_NO_SERVICE, "1");
    assert.equal(runCalls[0].env.KIOKU_INSTALL_DIR, appRoot);
    // El commit exacto anunciado (no la rama, que GitHub puede servir con caché), con su fecha, y sin dejar de seguir la rama.
    assert.equal(runCalls[0].env.KIOKU_REF, SHA_NEW);
    assert.equal(runCalls[0].env.KIOKU_TRACK_REF, "main");
    assert.ok(!Number.isNaN(Date.parse(runCalls[0].env.KIOKU_BUILD_COMMIT_DATE ?? "")));
    assert.equal(restarted, 1);
    assert.equal(mgr.snapshot().phase, "restarting");
  } finally {
    cleanup();
  }
});

test("el canal estable usa releases numeradas y solo instala el commit de una versión superior", async () => {
  const { root, cleanup } = tmpVault();
  const appRoot = path.join(root, "stable-app");
  mkdirSync(appRoot);
  writeFileSync(path.join(appRoot, "build-info.json"), JSON.stringify({
    version: "0.9.9", commit: SHA_OLD, ref: "@stable", repo: "EzequielMenor/kioku", channel: "linux-install",
  }));
  let release = { tag_name: "v0.9.8", draft: false, prerelease: false };
  const requests: string[] = [];
  const installs: Parameters<UpdateRunner>[0][] = [];
  const manager = new UpdateManager({
    home: root,
    appRoot,
    autoCheck: false,
    fetcher: async (url) => {
      requests.push(url);
      if (url.endsWith("/releases/latest")) return Response.json(release);
      return Response.json({ sha: SHA_NEW, date: "2026-12-17T12:00:00Z" });
    },
    runner: async (req) => { installs.push(req); return { ok: true }; },
    onRestart: () => {},
    restartDelayMs: 0,
  });
  try {
    await assert.rejects(() => manager.startInstall(), /versión estable/);
    assert.equal((await manager.checkNow()).updateAvailable, false);
    release = { ...release, tag_name: "v0.9.9" };
    assert.equal((await manager.checkNow()).updateAvailable, false);
    release = { ...release, tag_name: "v0.9.10", prerelease: true };
    assert.equal((await manager.checkNow()).updateAvailable, false);
    await assert.rejects(() => manager.startInstall(), /versión estable/);
    assert.deepEqual(requests, Array(3).fill("https://api.github.com/repos/EzequielMenor/kioku/releases/latest"));

    release = { ...release, prerelease: false };
    const status = await manager.checkNow();
    assert.equal(status.updateAvailable, true);
    assert.equal(status.latest?.version, "0.9.10");
    assert.equal(status.latest?.url, "https://github.com/EzequielMenor/kioku/releases/tag/v0.9.10");
    assert.equal(status.manualCommand, "");
    assert.equal(requests.at(-1), "https://api.github.com/repos/EzequielMenor/kioku/commits/tags%2Fv0.9.10");
    await assert.rejects(() => manager.startInstall(SHA_OLD), /ha cambiado/);
    await manager.startInstall(SHA_NEW);
    await manager.waitIdle();
    assert.equal(installs.length, 1);
    assert.equal(installs[0].ref, SHA_NEW);
    assert.equal(installs[0].env.KIOKU_REF, SHA_NEW);
    assert.equal(installs[0].env.KIOKU_TRACK_REF, "@stable");
  } finally {
    cleanup();
  }
});

test("UpdateManager maneja fallo del instalador sin reiniciar y bloquea auto-actualización en checkout git", async () => {
  const { root, cleanup } = tmpVault();
  const gitRoot = path.join(root, "git-app");
  mkdirSync(path.join(gitRoot, ".git", "refs", "heads"), { recursive: true });
  writeFileSync(path.join(gitRoot, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(path.join(gitRoot, ".git", "refs", "heads", "main"), SHA_OLD + "\n");

  const linuxRoot = path.join(root, "linux-app");
  mkdirSync(linuxRoot, { recursive: true });
  writeFileSync(path.join(linuxRoot, "build-info.json"), JSON.stringify({
    version: "0.8.0", commit: SHA_OLD, ref: "main", repo: "EzequielMenor/kioku", channel: "linux-install", installDir: linuxRoot, installedAt: "2026-11-15T10:00:00Z",
  }));

  try {
    const gitMgr = new UpdateManager({ home: root, appRoot: gitRoot, autoCheck: false });
    assert.equal(gitMgr.snapshot().canAutoUpdate, false);
    await assert.rejects(() => gitMgr.startInstall(), /código fuente/i);

    let restarted = 0;
    const failMgr = new UpdateManager({
      home: root,
      appRoot: linuxRoot,
      autoCheck: false,
      fetcher: async () => new Response(ATOM_SAMPLE, { status: 200 }),
      runner: async () => ({ ok: false, error: "falló la descarga simulada" }),
      onRestart: () => { restarted++; },
    });
    await failMgr.startInstall();
    await failMgr.waitIdle();
    assert.equal(restarted, 0);
    assert.equal(failMgr.snapshot().phase, "error");
    assert.match(failMgr.snapshot().error ?? "", /falló la descarga simulada/);

    // En macos-app dentro de /Applications/Kioku.app pasa KIOKU_MAC_APPS_DIR para no duplicar en ~/Applications.
    const macAppRoot = path.join(root, "SystemApps", "Kioku.app", "Contents", "Resources", "app");
    mkdirSync(macAppRoot, { recursive: true });
    writeFileSync(path.join(macAppRoot, "build-info.json"), JSON.stringify({
      version: "0.8.0", commit: SHA_OLD, ref: "main", repo: "EzequielMenor/kioku", channel: "macos-app", installedAt: "2026-11-19T10:00:00Z",
    }));
    let seenAppsDir: string | undefined;
    const macMgr = new UpdateManager({
      home: root,
      appRoot: macAppRoot,
      autoCheck: false,
      fetcher: async () => new Response(ATOM_SAMPLE, { status: 200 }),
      runner: async (req) => { seenAppsDir = req.env.KIOKU_MAC_APPS_DIR; return { ok: true }; },
      onRestart: () => {},
      restartDelayMs: 0,
    });
    await macMgr.startInstall();
    await macMgr.waitIdle();
    assert.equal(seenAppsDir, path.join(root, "SystemApps"));
  } finally {
    cleanup();
  }
});

test("API /api/update/* restringida a escritorio local: móvil y compañero reciben 403", async () => {
  const { root, cleanup } = tmpVault();
  const web = mkdtempSync(path.join(os.tmpdir(), "kioku-upd-web-"));
  writeFileSync(path.join(web, "index.html"), "<h1>hola</h1>");
  const appRoot = path.join(root, "app");
  mkdirSync(appRoot, { recursive: true });
  writeFileSync(path.join(appRoot, "build-info.json"), JSON.stringify({
    version: "0.8.0", commit: SHA_OLD, ref: "main", repo: "EzequielMenor/kioku", channel: "macos-app", installedAt: "2026-11-15T10:00:00Z",
  }));

  let installs = 0;
  const j = await Kioku.open({ root });
  const updates = new UpdateManager({
    home: root,
    appRoot,
    autoCheck: false,
    fetcher: async () => new Response(ATOM_SAMPLE, { status: 200 }),
    runner: async () => { installs++; return { ok: true }; },
    onRestart: () => {},
    restartDelayMs: 0,
  });
  const key = loadOrCreateKey(root);
  const compKey = loadOrCreateCompanionKey(root);
  const srv = await startServer(j, { port: 0, webDir: web, key, updates, allowedHosts: ["phone.ts.net"] });
  const devs = new Devices(root);
  const { key: mobKey } = devs.redeem(devs.enrollment().token, "iPhone");

  try {
    const req = (p: string, method: string, k: string, host?: string, body?: unknown) =>
      new Promise<{ status: number; json: <T>() => Promise<T> }>((resolve, reject) => {
        const payload = body ? JSON.stringify(body) : "";
        const r = http.request({
          hostname: "127.0.0.1", port: srv.port, path: p, method,
          headers: {
            "x-kioku-key": k,
            ...(host ? { host } : {}),
            ...(body ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) } : {}),
          },
        }, (res) => {
          let out = "";
          res.on("data", (d) => { out += d; });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, json: async () => JSON.parse(out) }));
        });
        r.on("error", reject);
        if (payload) r.write(payload);
        r.end();
      });

    assert.equal((await req("/api/update/status", "GET", mobKey)).status, 403);
    assert.equal((await req("/api/update/check", "POST", mobKey)).status, 403);
    assert.equal((await req("/api/update/install", "POST", mobKey, undefined, { confirm: true })).status, 403);

    assert.equal((await req("/api/update/status", "GET", compKey)).status, 403);
    assert.equal((await req("/api/update/check", "POST", compKey)).status, 403);
    assert.equal((await req("/api/update/install", "POST", compKey, undefined, { confirm: true })).status, 403);

    // Host remoto con clave completa no puede disparar instalación local.
    assert.equal((await req("/api/update/install", "POST", key, "phone.ts.net", { confirm: true })).status, 403);
    // Sin confirm: true responde 400.
    assert.equal((await req("/api/update/install", "POST", key, undefined, {})).status, 400);
    assert.equal(installs, 0);

    // Escritorio local consulta, comprueba e instala.
    const checked = await req("/api/update/check", "POST", key, undefined, {});
    assert.equal(checked.status, 200);
    const data = await checked.json() as { updateAvailable: boolean; latest: { commit: string } };
    assert.equal(data.updateAvailable, true);
    assert.equal(data.latest.commit, SHA_NEW);

    const installed = await req("/api/update/install", "POST", key, undefined, { confirm: true });
    assert.equal(installed.status, 202);
    await updates.waitIdle();
    assert.equal(installs, 1);
  } finally {
    await srv.close(); j.close(); cleanup();
    rmSync(web, { recursive: true, force: true });
  }
});

test("build-macos-app.mjs graba build-info.json dentro de Kioku.app con commit y canal macos-app", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "kioku-mac-stamp-"));
  try {
    const runtime = path.join(dir, "node");
    const hdr = Buffer.alloc(32);
    hdr.writeUInt32LE(0xfeedfacf, 0); hdr.writeUInt32LE(0x0100000c, 4); hdr.writeUInt32LE(2, 12);
    writeFileSync(runtime, hdr);
    const out = path.join(dir, "Kioku.app");
    const res = spawnSync(process.execPath, [path.resolve("scripts/build-macos-app.mjs"), "--node", runtime, "--output", out], {
      encoding: "utf8",
      env: { ...process.env, KIOKU_BUILD_COMMIT: SHA_NEW, KIOKU_BUILD_REF: "main", KIOKU_BUILD_REPO: "EzequielMenor/kioku" },
    });
    assert.equal(res.status, 0, res.stderr);
    const info = readBuildInfo(path.join(out, "Contents", "Resources", "app"), { inDocker: false });
    assert.equal(info.channel, "macos-app");
    assert.equal(info.commit, SHA_NEW);
    assert.equal(info.ref, "main");
    assert.equal(JSON.parse(readFileSync(path.join(out, "Contents", "Resources", "app", "package.json"), "utf8")).version, info.version);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("UI escritorio muestra aviso de actualización y ejecuta Actualizar ahora tras confirmar; móvil no lo ve", { skip: browserSkip, timeout: 60_000 }, async () => {
  const { root, cleanup } = tmpVault();
  const appRoot = path.join(root, "app");
  mkdirSync(appRoot, { recursive: true });
  writeFileSync(path.join(appRoot, "build-info.json"), JSON.stringify({
    version: "0.8.0", commit: SHA_OLD, ref: "main", repo: "EzequielMenor/kioku", channel: "macos-app", installedAt: "2026-11-15T10:00:00Z",
  }));

  let installs = 0;
  const j = await Kioku.open({ root });
  const updates = new UpdateManager({
    home: root,
    appRoot,
    autoCheck: false,
    fetcher: async () => new Response(ATOM_SAMPLE, { status: 200 }),
    runner: async () => { installs++; return { ok: true }; },
    onRestart: () => {},
    restartDelayMs: 50,
  });
  await updates.checkNow();
  const key = loadOrCreateKey(root);
  const srv = await startServer(j, { port: 0, webDir: WEB, key, updates });
  const devs = new Devices(root);
  const { key: mobKey } = devs.redeem(devs.enrollment().token, "Tablet");
  const profile = mkdtempSync(path.join(os.tmpdir(), "kioku-upd-browser-"));
  let p: Awaited<ReturnType<typeof launch>> | undefined;

  try {
    p = await launch(profile);
    const page = p;

    // 1) En sesión móvil no existe ni banner ni tarjeta de actualizaciones.
    await page.send("Network.enable");
    await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
    await page.send("Page.navigate", { url: `${srv.url}/?k=${mobKey}#/conexiones` });
    await until(() => page.ev<boolean>(`!!document.querySelector('.connections') && localStorage.getItem('role') === 'mobile'`), "pantalla conexiones móvil");
    assert.equal(await page.ev<boolean>(`!!document.querySelector('.updatebar, [data-updates-panel], .settings a[href="#/ajustes/actualizaciones"]')`), false);

    // 2) En escritorio muestra banner + tarjeta, pide confirmación y avanza a reinicio.
    await page.send("Network.clearBrowserCookies");
    await page.send("Emulation.clearDeviceMetricsOverride");
    await page.ev(`localStorage.clear(); sessionStorage.clear();`);
    await page.send("Page.navigate", { url: `${srv.url}/?k=${key}#/hoy` });
    await until(() => page.ev<boolean>(`!!document.querySelector('.updatebar .primary')`), "banner de actualización en escritorio");
    assert.match(await page.ev<string>(`document.querySelector('.updatebar').textContent`), /Hay una versión nueva de Kioku/);

    await page.ev(`[...document.querySelectorAll('.updatebar button')].find((button) => button.textContent === 'Detalles').click()`);
    await until(() => page.ev<boolean>(`!!document.querySelector('[data-updates-panel] .primary')`), "tarjeta de Actualizaciones en Ajustes");
    assert.equal(await page.ev<string>(`document.querySelector('.settings a[aria-current="page"]').textContent`), "Actualizaciones");
    assert.equal(await page.ev<boolean>(`!!document.querySelector('.connections')`), false);
    assert.match(await page.ev<string>(`document.querySelector('[data-updates-panel]').textContent`), /Hay una actualización disponible/);

    await page.ev(`document.querySelector('[data-updates-panel] .primary').click()`);
    await until(() => page.ev<boolean>(`!!document.querySelector('[role=alertdialog] .primary')`), "diálogo de confirmación");
    await page.ev(`document.querySelector('[role=alertdialog] .primary').click()`);
    await until(() => page.ev<boolean>(`document.body.textContent.includes('Reiniciando Kioku')`), "estado de reinicio tras instalar");
    assert.equal(installs, 1);
  } finally {
    await p?.close();
    await srv.close(); j.close(); cleanup();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("UpdateManager no ofrece «actualizar» a un commit más antiguo que el instalado (build local por delante de GitHub)", async () => {
  const { root, cleanup } = tmpVault();
  const appRoot = path.join(root, "fake-app");
  mkdirSync(appRoot, { recursive: true });
  const stamp = (commitDate: string) => writeFileSync(path.join(appRoot, "build-info.json"), JSON.stringify({
    version: "0.8.0", commit: SHA_OLD, commitDate, ref: "main", repo: "EzequielMenor/kioku", channel: "macos-app", installedAt: "2026-12-14T10:00:00Z",
  }));
  try {
    const mgr = new UpdateManager({
      home: root, appRoot, now: () => 1_000_000, cacheTtlMs: 60_000,
      fetcher: async () => new Response(ATOM_SAMPLE, { status: 200, headers: { "content-type": "application/atom+xml" } }),
      runner: async () => ({ ok: true }), onRestart: () => {}, restartDelayMs: 0,
    });
    stamp("2026-12-14T09:00:00Z"); // posterior al último commit publicado (2026-11-15T19:00:00Z)
    const ahead = await mgr.checkNow();
    assert.equal(ahead.installed.commitDate, "2026-12-14T09:00:00Z");
    assert.equal(ahead.updateAvailable, false);
    stamp("2026-11-01T09:00:00Z"); // anterior: sí hay actualización
    assert.equal(mgr.snapshot().updateAvailable, true);
    mgr.close();
  } finally { cleanup(); }
});

test("progreso: sigue las líneas reales del instalador, nunca retrocede y avisa solo si algo cambia", async () => {
  // Si alguien cambia los textos del instalador, la barra se quedaría parada: se comprueba contra los scripts.
  const scripts = ["install-macos.command", "install.sh", "build-macos-native.sh"].map((f) => readFileSync(path.resolve("scripts", f), "utf8")).join("\n");
  for (const s of INSTALL_STEPS) {
    if (s.starts === "Build complete") continue; // lo escribe Swift
    const echoed = s.starts === "Descargando node-" ? "Descargando ${file}" : s.starts;
    assert.ok(scripts.includes(`echo "${echoed}`), `ningún script escribe «${s.starts}…»`);
  }
  assert.equal(installProgress("cualquier otra cosa"), null);
  assert.equal(installProgress("[0 / 0]"), null);
  assert.ok(installProgress("[71 / 71]")!.percent <= 92);

  const { root, cleanup } = tmpVault();
  const appRoot = path.join(root, "app");
  mkdirSync(appRoot, { recursive: true });
  writeFileSync(path.join(appRoot, "build-info.json"), JSON.stringify({ version: "0.8.0", commit: SHA_OLD, ref: "main", repo: "EzequielMenor/kioku", channel: "macos-app", installedAt: "2026-11-15T10:00:00Z" }));
  try {
    const mgr = new UpdateManager({
      home: root, appRoot, autoCheck: false, restartDelayMs: 0, onRestart: () => {},
      runner: async (_req, onLine) => {
        for (const l of ["Instalando Kioku. Tarda unos minutos y necesita Internet.", "Descargando node-v24.1.0-darwin-arm64.tar.gz…", "Descargando Kioku (main)…", "Preparando la aplicación…", "Compilando Kio (Swift, release)…", "[30 / 34]", "[34 / 71]", "ruido", "[71 / 71]", "Build complete! (10,57 s)"]) onLine?.(l);
        return { ok: true };
      },
    });
    assert.equal(mgr.snapshot().progress, null);
    const seen: { percent: number; step: string }[] = [];
    mgr.subscribe((s) => { if (s.progress) seen.push({ percent: s.progress.percent, step: s.progress.step }); });
    await mgr.startInstall();
    await mgr.waitIdle();
    const pct = seen.map((x) => x.percent);
    assert.deepEqual(pct, [...pct].sort((a, b) => a - b), "nunca retrocede");
    assert.deepEqual(pct, [1, 3, 6, 16, 22, 40, 54, 56, 73, 92, 100]);
    assert.equal(seen.at(-1)!.step, "Reiniciando Kioku");

    const fail = new UpdateManager({ home: root, appRoot, autoCheck: false, runner: async () => ({ ok: false, error: "sin red" }) });
    await fail.startInstall(); await fail.waitIdle();
    assert.equal(fail.snapshot().progress, null, "tras un fallo no queda una barra a medias");
  } finally { cleanup(); }
});


test("UpdateManager: si falla la comprobación automática, vuelve a idle y avisa para que la interfaz deje de buscar", async () => {
  const { root, cleanup } = tmpVault();
  const appRoot = path.join(root, "fake-app");
  mkdirSync(appRoot, { recursive: true });
  writeFileSync(path.join(appRoot, "build-info.json"), JSON.stringify({
    version: "0.8.0", commit: SHA_OLD, ref: "main", repo: "EzequielMenor/kioku", channel: "macos-app", installedAt: "2026-11-15T10:00:00Z",
  }));
  try {
    let fetches = 0;
    const mgr = new UpdateManager({
      home: root, appRoot, autoCheck: true, cacheTtlMs: 60_000,
      fetcher: async () => { fetches++; throw new TypeError("fetch failed"); },
      onRestart: () => {}, restartDelayMs: 0,
    });
    const phases: string[] = [];
    mgr.subscribe((s) => phases.push(s.phase));
    const initial = await mgr.status();
    assert.equal(initial.phase, "idle", "la primera respuesta ya deja el botón en «Buscar actualizaciones»");
    await new Promise((r) => setTimeout(r, 10));
    await mgr.waitIdle();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetches, 1, "la comprobación de fondo sí se lanzó");
    assert.equal(mgr.snapshot().phase, "idle");
    assert.equal(mgr.snapshot().error, null, "una comprobación automática no muestra error en la tarjeta");
    assert.ok(phases.includes("idle"), `la comprobación de fondo avisa el paso a idle: ${phases.join(",")}`);
    mgr.close();
  } finally { cleanup(); }
});

test("UpdateManager: «fetch failed» se explica en español al comprobar a mano", async () => {
  const { root, cleanup } = tmpVault();
  const appRoot = path.join(root, "fake-app");
  mkdirSync(appRoot, { recursive: true });
  writeFileSync(path.join(appRoot, "build-info.json"), JSON.stringify({
    version: "0.8.0", commit: SHA_OLD, ref: "main", repo: "EzequielMenor/kioku", channel: "macos-app", installedAt: "2026-11-15T10:00:00Z",
  }));
  try {
    const mgr = new UpdateManager({
      home: root, appRoot, autoCheck: false,
      fetcher: async () => { throw new TypeError("fetch failed"); },
      onRestart: () => {}, restartDelayMs: 0,
    });
    const s = await mgr.checkNow();
    assert.equal(s.phase, "error");
    assert.match(s.error ?? "", /No se pudo consultar la actualización|internet|feed|buscar de nuevo/i);
    assert.doesNotMatch(s.error ?? "", /fetch failed/i);
  } finally { cleanup(); }
});
