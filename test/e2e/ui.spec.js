// Browser smoke test: modular UI loads without errors, reboot markers and
// boot navigation work against a real server instance.
const { test, expect } = require("@playwright/test");
const { startServer, bootLines } = require("./server");

let srv;
const errors = [];

test.beforeAll(async () => {
  srv = await startServer();
  await srv.sendSyslog(bootLines([111, 222, 333], 5));
});

test.afterAll(async () => {
  await srv.stop();
});

test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  await page.goto(srv.baseUrl + "/");
});

test.afterEach(() => {
  expect(errors, "no JS errors on the page").toEqual([]);
});

test("loads sources and shows one reboot marker per boot", async ({ page }) => {
  await expect(page).toHaveTitle(/Lightinator Log Viewer/);
  const source = page.locator(".source-item");
  await expect(source).toHaveCount(1);
  await source.click();

  await expect(page.locator(".log-row")).toHaveCount(15);
  await expect(page.locator(".reboot-marker")).toHaveText(["↻ boot 1", "↻ boot 2", "↻ boot 3"]);
  await expect(page.locator("#pager-info")).toHaveText("All 15 entries");
});

test("boot picker lists boots and jumps to a boot start", async ({ page }) => {
  await page.locator(".source-item").click();
  await expect(page.locator(".log-row")).toHaveCount(15);

  await page.locator("#boot-picker-btn").click();
  const items = page.locator(".boot-item");
  await expect(items).toHaveCount(3);
  await expect(items.locator(".boot-no")).toHaveText(["↻ 3", "↻ 2", "↻ 1"]);

  await items.nth(1).click(); // boot 2
  await expect(page.locator("#boot-picker")).not.toHaveClass(/open/);
  // window starts at boot 2's first row and shows its marker on top
  const first = page.locator("#log-list > *").first();
  await expect(first).toHaveClass(/reboot-marker/);
  await expect(first).toHaveText("↻ boot 2");
});

test("prev/next boot buttons navigate between markers", async ({ page }) => {
  await page.locator(".source-item").click();
  await expect(page.locator(".log-row")).toHaveCount(15);

  // make the list scrollable so marker navigation has an effect
  await page.locator("#log-list").evaluate((el) => { el.style.height = "120px"; el.style.flex = "none"; });
  await page.locator("#log-list").evaluate((el) => { el.scrollTop = 0; });

  const scrollTop = () => page.locator("#log-list").evaluate((el) => el.scrollTop);
  const marker = (n) => page.locator(".reboot-marker").nth(n).evaluate((el) => el.offsetTop);

  await page.locator("#boot-next-btn").click();
  expect(await scrollTop()).toBe(await marker(1));
  await page.locator("#boot-next-btn").click();
  expect(await scrollTop()).toBe(await marker(2));
  await page.locator("#boot-prev-btn").click();
  expect(await scrollTop()).toBe(await marker(1));
});

test("tabs, settings and search panel are wired", async ({ page }) => {
  await page.locator('.tab[data-tab="controllers"]').click();
  await expect(page.locator("#controllers-panel")).toHaveClass(/visible/);

  await page.locator('.tab[data-tab="search"]').click();
  await expect(page.locator("#search-panel")).toHaveClass(/visible/);
  await expect(page.locator("#search-query")).toBeFocused();

  await page.locator("#search-query").fill("message 3");
  await page.locator("#search-btn").click();
  await expect(page.locator("#search-results .search-match")).toHaveCount(3);

  await page.locator("#settings-btn").click();
  await expect(page.locator("#settings-overlay")).toHaveClass(/open/);
  await page.locator("#settings-close").click();
  await expect(page.locator("#settings-overlay")).not.toHaveClass(/open/);
});

test("controllers panel has removal controls and renders cards", async ({ page }) => {
  // own server instance: seeded controllers would also show up in the sources sidebar
  const ctrlSrv = await startServer({
    controllers: [
      { ip: "127.0.0.2", name: "alpha", last_seen: new Date().toISOString() },
      { ip: "127.0.0.3", name: "beta", last_seen: new Date(Date.now() - 40 * 86_400_000).toISOString() },
    ],
  });

  try {
    await page.goto(ctrlSrv.baseUrl + "/");
    await page.locator('.tab[data-tab="controllers"]').click();
    await expect(page.locator("#controllers-panel")).toHaveClass(/visible/);

    const removeSelected = page.locator("#remove-selected-btn");
    await expect(removeSelected).toBeVisible();
    await expect(removeSelected).toBeDisabled();
    await expect(page.locator("#stale-days")).toHaveValue("30");
    await expect(page.locator("#remove-stale-btn")).toBeVisible();

    const cards = page.locator(".ctrl-card");
    await expect(cards).toHaveCount(2);
    await expect(page.locator("#ctrl-status")).toHaveText("2 controller(s)");
    await expect(cards.locator(".ctrl-remove-btn")).toHaveCount(2);
    await expect(cards.first().locator(".ctrl-log-received")).toContainText("last seen:");

    // selecting a card enables the bulk button
    await cards.first().locator(".ctrl-select").check();
    await expect(removeSelected).toBeEnabled();
    await expect(removeSelected).toHaveText(/\(1\)/);
    await cards.first().locator(".ctrl-select").uncheck();
    await expect(removeSelected).toBeDisabled();

    // cancelled confirm must not call the API
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.locator("#remove-stale-btn").click();
    await expect(cards).toHaveCount(2);

    // auto-accept any native confirm dialogs that pop up during removal
    page.on("dialog", (dialog) => dialog.accept());
    await page.locator("#remove-stale-btn").click();

    await expect(page.locator("#ctrl-status")).toHaveText(/Removed 1 stale controller\(s\) incl\. logs: 127\.0\.0\.3/);
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toHaveAttribute("data-ip", "127.0.0.2");
  } finally {
    await ctrlSrv.stop();
  }
});

test("build badge opens the what's-new modal; Escape closes it", async ({ page }) => {
  const badge = page.locator("#build-info");
  await expect(badge).toHaveText(/Build #/);
  await badge.click();

  const overlay = page.locator("#changelog-overlay");
  await expect(overlay).toHaveClass(/open/);
  await expect(page.locator("#changelog-meta")).toHaveText(/Build #/);

  const body = page.locator("#changelog-body");
  const builds = body.locator(".cl-build");
  if (await builds.count()) {
    await expect(builds.first().locator(".cl-build-header")).toContainText("Build #");
    // the current build, when listed, is always on top
    if (await body.locator(".cl-build.current").count()) {
      await expect(builds.first()).toHaveClass(/current/);
    }
  } else {
    await expect(body.locator(".empty")).toHaveText("No changelog available in this build");
  }

  await page.keyboard.press("Escape");
  await expect(overlay).not.toHaveClass(/open/);

  await badge.click();
  await expect(overlay).toHaveClass(/open/);
  await page.locator("#changelog-close-btn").click();
  await expect(overlay).not.toHaveClass(/open/);
});

test("HTML escaping prevents attribute injection and unsafe link protocols", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { escHtml, safeHttpUrl } = await import('/js/common.js');
    const value = `ordinary" data-injected="yes'`;
    const container = document.createElement('div');
    container.innerHTML = `<input value="${escHtml(value)}" />`;
    return {
      value: container.firstChild.value,
      injected: container.firstChild.hasAttribute('data-injected'),
      unsafeUrl: safeHttpUrl('javascript:alert(1)'),
      credentialUrl: safeHttpUrl('https://user:password@example.test/'),
      safeUrl: safeHttpUrl('https://example.test/issues/1'),
    };
  });
  expect(result).toEqual({ value: `ordinary" data-injected="yes'`, injected: false, unsafeUrl: '', credentialUrl: '', safeUrl: 'https://example.test/issues/1' });
});

test("controller values cannot inject inline event handlers", async ({ page }) => {
  const ip = `127.0.0.1');window.__injected=true;//`;
  await page.route('**/api/v1/controllers', route => route.fulfill({ json: { items: [{ ip, name: 'review', groups: [], loggingEnabled: true }] } }));
  await page.locator('.tab[data-tab="controllers"]').click();
  const toggle = page.locator('#ctrl-grid .toggle-btn');
  await expect(toggle).toHaveCount(1);
  await expect(toggle).toHaveAttribute('data-ip', ip);
  expect(await toggle.getAttribute('onclick')).toBeNull();
});

test("crash Markdown sanitizes injected handlers and unsafe links", async ({ page }) => {
  await page.route('**/invalid', route => route.fulfill({ contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64') }));
  await page.evaluate(async () => {
    const { openCrashModal } = await import('/js/crash.js');
    openCrashModal({ crashDecode: 'dump\n--- AI Analysis ---\n**Safe analysis**\n<img src="invalid" onerror="window.__injected=true">\n[unsafe](javascript:alert(1))' });
  });
  const body = page.locator('#crash-modal-body');
  await expect(body.locator('strong')).toHaveText('Safe analysis');
  await expect(body.locator('[onerror], script, a[href^="javascript:"]')).toHaveCount(0);
  expect(await page.evaluate(() => Boolean(window.__injected))).toBe(false);
  await page.evaluate(async () => {
    delete window.DOMPurify;
    const { openCrashModal } = await import('/js/crash.js');
    openCrashModal({ crashDecode: '<img src="invalid" onerror="window.__injected=true">' });
  });
  await expect(body.locator('img')).toHaveCount(0);
  await expect(body).toHaveText('<img src="invalid" onerror="window.__injected=true">');
});

test("crash window reruns the decoder without replacing the AI analysis action", async ({ page }) => {
  await page.route("**/api/v1/crashes/42/decode", async route => {
    expect(route.request().method()).toBe("POST");
    await route.fulfill({ json: { id: 42, crashDecode: "corrected stack decode", rawDump: "raw register line\nraw stack row" } });
  });
  await page.evaluate(async () => {
    const { openCrashModal } = await import("/js/crash.js");
    openCrashModal({ id: 42, sourceIp: "192.0.2.42", gitVersion: "firmware-tag", smingVersion: "sming-tag", crashDecode: "old decode", rawDump: "original register line\noriginal stack row" });
  });

  await expect(page.locator("#crash-rerun-btn")).toBeVisible();
  await expect(page.locator("#crash-analyze-btn")).toBeVisible();
  await expect(page.locator("#crash-modal-meta")).toContainText("Firmware firmware-tag");
  await expect(page.locator("#crash-modal-meta")).toContainText("Sming sming-tag");
  await page.locator("#crash-raw-tab").click();
  await expect(page.locator("#crash-modal-body")).toHaveText("original register line\noriginal stack row");
  await page.locator("#crash-decoded-tab").click();
  await expect(page.locator("#crash-modal-body")).toContainText("old decode");
  await page.locator("#crash-rerun-btn").click();
  await expect(page.locator("#crash-modal-body")).toContainText("corrected stack decode");
  await page.locator("#crash-raw-tab").click();
  await expect(page.locator("#crash-modal-body")).toHaveText("raw register line\nraw stack row");
});

test("manual crash analysis shows a progress overlay until the request completes", async ({ page }) => {
  let finishRequest;
  const requestGate = new Promise(resolve => { finishRequest = resolve; });
  await page.route("**/api/v1/crashes/44/analyze/stream", async route => {
    await requestGate;
    await route.fulfill({
      contentType: "application/x-ndjson",
      body: [
        { type: "stage", stage: "repositories" },
        { type: "stage", stage: "decoding" },
        { type: "context", phase: "initial", files: [{ repo: "Sming", file: "Arch/Esp8266/Crash.cpp", startLine: 10, stopLine: 14 }] },
        { type: "stage", stage: "context" },
        { type: "context", phase: "supplemental", files: [{ repo: "firmware", file: "src/main.cpp", startLine: 22, stopLine: 30 }] },
        { type: "stage", stage: "final" },
        { type: "reset", model: "local-model" },
        { type: "activity", activity: "thinking", text: "Checking whether the evidence supports the strongest hypothesis.\n", characters: 58 },
        { type: "token", text: "Completed " },
        { type: "token", text: "analysis" },
        { type: "complete", id: 44, crashDecode: "decoded dump\n--- AI Analysis ---\nCompleted analysis" },
      ].map(event => JSON.stringify(event)).join("\n") + "\n",
    });
  });
  await page.evaluate(async () => {
    const { openCrashModal } = await import("/js/crash.js");
    openCrashModal({ id: 44, crashDecode: "decoded dump" });
  });

  await page.locator("#crash-analyze-btn").click();
  const progress = page.locator("#crash-analysis-progress");
  await expect(progress).toBeVisible();
  await expect(progress).toContainText("Analyzing crash");
  await expect(page.locator("#crash-analyze-btn")).toBeDisabled();
  finishRequest();
  await expect(progress).toBeHidden();
  await expect(page.locator("#crash-analysis-stage")).toHaveText("Model is generating its analysis…");
  await expect(page.locator("#crash-analysis-model-status")).toContainText("Thinking text: 58 characters received");
  await expect(page.locator("#crash-analysis-thinking")).toContainText("Checking whether the evidence supports the strongest hypothesis.");
  await expect(page.locator("#crash-analysis-throughput")).toContainText("tokens/s (estimated from streamed characters)");
  await expect(page.locator("#crash-analysis-stream")).toContainText("Completed analysis");
  const contextRows = page.locator("#crash-analysis-context-rows tr");
  await expect(contextRows).toHaveCount(2);
  await expect(contextRows.nth(0)).toContainText("Arch/Esp8266/Crash.cpp");
  await expect(contextRows.nth(0)).toContainText("10–14");
  await expect(contextRows.nth(1)).toContainText("src/main.cpp");
  await expect(contextRows.nth(1)).toContainText("22–30");
  await expect(page.locator("#crash-modal-body")).toContainText("Completed analysis");
});

test("failed decoder rerun displays the error and raw stack in the crash window", async ({ page }) => {
  await page.route("**/api/v1/crashes/43/decode", route => route.fulfill({ json: {
    id: 43,
    crashDecode: "[Crash decode error: ELF download unavailable]\n\nRaw stack dump:\npc=0x40201000\nStack dump:\n3ffff000: 40201000",
    rawDump: "pc=0x40201000\nStack dump:\n3ffff000: 40201000",
  } }));
  await page.evaluate(async () => {
    const { openCrashModal } = await import("/js/crash.js");
    openCrashModal({ id: 43, sourceIp: "192.0.2.43", crashDecode: "old decode" });
  });

  await page.locator("#crash-rerun-btn").click();
  await expect(page.locator("#crash-modal-body")).toContainText("ELF download unavailable");
  await expect(page.locator("#crash-modal-body")).toContainText("Raw stack dump:");
  await expect(page.locator("#crash-modal-body")).toContainText("3ffff000: 40201000");
  await page.locator("#crash-raw-tab").click();
  await expect(page.locator("#crash-modal-body")).toHaveText("pc=0x40201000\nStack dump:\n3ffff000: 40201000");
});

test("uploading ELF and map from the crash window installs them in order and shows the new decode", async ({ page }) => {
  const calls = [];
  await page.route("**/api/v1/crashes/45/artifacts", route => route.fulfill({ json: {
    id: 45, gitVersion: "V5.1-1-develop-dirty", soc: "esp32", buildType: "debug", elf: { present: false }, map: { present: false },
  } }));
  await page.route("**/api/v1/crashes/45/artifacts/*", async route => {
    const request = route.request();
    calls.push(`${request.method()} ${new URL(request.url()).pathname.split("/").pop()} ${request.headers()["x-filename"]} ${request.postDataBuffer().length}`);
    await route.fulfill({ json: { kind: "elf" } });
  });
  await page.route("**/api/v1/crashes/45/decode", route => {
    calls.push("POST decode");
    return route.fulfill({ json: { id: 45, crashDecode: "PC: Application::crash() at application.cpp:1738", rawDump: "pc=0x400d5ca2" } });
  });
  await page.evaluate(async () => {
    const { openCrashModal } = await import("/js/crash.js");
    openCrashModal({ id: 45, sourceIp: "192.0.2.45", crashDecode: "[ELF download failed: HTTP 404]" });
  });

  await expect(page.locator("#crash-upload-btn")).toBeVisible();
  await page.locator("#crash-upload-btn").hover();
  await expect(page.locator("#crash-upload-btn")).toHaveAttribute("title", /V5\.1-1-develop-dirty · esp32 · debug\nELF: not cached/);
  await page.locator("#crash-upload-input").setInputFiles([
    { name: "app.map", mimeType: "text/plain", buffer: Buffer.from("map") },
    { name: "app.out", mimeType: "application/octet-stream", buffer: Buffer.from("\x7fELF-image") },
  ]);
  await expect(page.locator("#crash-modal-body")).toContainText("application.cpp:1738");
  expect(calls).toEqual(["PUT elf app.out 10", "PUT map app.map 3", "POST decode"]);
});

test("Copilot settings offer one-click MCP install for the hosted endpoint", async ({ page }) => {
  await page.locator("#settings-btn").click();
  await page.locator('.stab[data-stab="copilot"]').click();
  const url = `${srv.baseUrl}/mcp`;
  await expect(page.locator("#mcp-url")).toHaveValue(url);
  await expect(page.locator("#stab-footer-svc")).toBeHidden();
  const href = await page.locator("#mcp-install-vscode").getAttribute("href");
  expect(href.startsWith("vscode:mcp/install?")).toBe(true);
  expect(JSON.parse(decodeURIComponent(href.slice("vscode:mcp/install?".length)))).toEqual({ name: "lightinator-logs", type: "http", url });
  expect(JSON.parse(await page.locator("#mcp-config-json").inputValue())).toEqual({ mcpServers: { "lightinator-logs": { type: "http", url } } });
});

test("credential settings are write-only and support replacement, preservation, and clearing", async ({ page }) => {
  const save = await page.request.post(srv.baseUrl + '/api/v1/service-config', {
    data: { values: { LLS_GITHUB_TOKEN: 'browser-private-token', GEMINI_API_KEY: 'browser-private-key' } },
  });
  expect(save.ok()).toBe(true);
  await page.locator('#settings-btn').click();
  await page.locator('.stab[data-stab="github"]').click();
  const github = page.locator('#svc-field-LLS_GITHUB_TOKEN');
  const gemini = page.locator('#svc-field-GEMINI_API_KEY');
  await expect(github).toHaveAttribute('type', 'password');
  await expect(github).toHaveValue('');
  await expect(github).toHaveAttribute('placeholder', 'Configured');
  await expect(gemini).toHaveValue('');
  expect(await page.locator('#svc-fields').innerHTML()).not.toContain('browser-private');
  await page.locator('#svc-save').click();
  await expect(page.locator('#svc-status')).toContainText('Saved');
  let settings = await (await page.request.get(srv.baseUrl + '/api/v1/service-config')).json();
  expect(settings.credentialsConfigured.LLS_GITHUB_TOKEN).toBe(true);
  await github.fill('replacement-private-token');
  await page.locator('#svc-save').click();
  await expect(github).toHaveValue('');
  await page.locator('.svc-clear-secret[data-key="LLS_GITHUB_TOKEN"]').click();
  await page.locator('#svc-save').click();
  await expect(github).toHaveAttribute('placeholder', 'Not configured');
  settings = await (await page.request.get(srv.baseUrl + '/api/v1/service-config')).json();
  expect(settings.credentialsConfigured).toEqual({ LLS_GITHUB_TOKEN: false, GEMINI_API_KEY: true });
  await page.request.post(srv.baseUrl + '/api/v1/service-config', { data: { values: { GEMINI_API_KEY: null } } });

  expect((await page.request.put(srv.baseUrl + '/api/v1/loki/config', {
    data: { username: 'user', password: 'browser-private-password' },
  })).ok()).toBe(true);
  await page.locator('.stab[data-stab="loki"]').click();
  const password = page.locator('#loki-pass');
  await expect(password).toHaveValue('');
  await expect(password).toHaveAttribute('placeholder', 'Configured');
  await page.locator('#loki-save').click();
  await expect(page.locator('#loki-status')).toContainText('Saved');
  expect((await (await page.request.get(srv.baseUrl + '/api/v1/loki/config')).json()).passwordConfigured).toBe(true);
  await page.locator('#loki-clear-pass').click();
  await page.locator('#loki-save').click();
  await expect(password).toHaveAttribute('placeholder', 'Not configured');
});

test("live refresh updates existing crashes and catches up bursts beyond 200 rows", async ({ page }) => {
  let phase = 0;
  const row = id => ({ id, sourceIp: '192.0.2.10', message: `entry ${id}`, receivedAt: new Date().toISOString(), boot: 1 });
  await page.route('**/api/v1/logs?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (phase < 2) {
      await route.fulfill({ json: { items: [{ ...row(1), crashDecode: phase === 0 ? '[decoding in progress]' : 'finished decode' }], total: 1, nextBefore: null, nextAfter: null } });
      return;
    }
    const start = Number(params.get('from')) || 202;
    const stop = Math.min(401, start + 199);
    await route.fulfill({ json: { items: Array.from({ length: stop - start + 1 }, (_, index) => row(start + index)), total: 401, nextBefore: start > 1 ? start : null, nextAfter: stop < 401 ? stop + 1 : null } });
  });
  await page.evaluate(async () => {
    const checkbox = document.getElementById('auto-refresh');
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event('change'));
    await (await import('/js/logs.js')).selectSource('192.0.2.10');
  });
  phase = 1;
  await page.evaluate(async () => { await (await import('/js/logs.js')).fetchLogs(); });
  expect(await page.evaluate(async () => (await import('/js/logs.js')).getRows()[0].crashDecode)).toBe('finished decode');
  phase = 2;
  await page.evaluate(async () => { await (await import('/js/logs.js')).fetchLogs(); });
  const ids = await page.evaluate(async () => (await import('/js/logs.js')).getRows().map(record => record.id));
  expect(ids).toEqual(Array.from({ length: 401 }, (_, index) => index + 1));
  await expect(page.locator('#pager-info')).toHaveText('All 401 entries');
});

test("AI provider settings edit fallback order and preserve write-only backend tokens", async ({ page }) => {
  const initial = [{ id: 'local', type: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: ['local-model'], token: 'provider-private-token' }];
  expect((await page.request.post(srv.baseUrl + '/api/v1/service-config', { data: { values: { LLS_AI_BACKENDS: JSON.stringify(initial) } } })).ok()).toBe(true);
  await page.locator('#settings-btn').click();
  await page.locator('.stab[data-stab="ai"]').click();
  const editor = page.locator('#svc-field-LLS_AI_BACKENDS');
  await expect(editor.locator('.ai-backend-row')).toHaveCount(1);
  await expect(editor.locator('[data-ai-field="token"]')).toHaveValue('');
  await expect(editor.locator('[data-ai-field="token"]')).toHaveAttribute('placeholder', 'Configured');
  expect(await editor.innerHTML()).not.toContain('provider-private-token');
  await expect(editor.locator('[data-backend-id="local"] [data-ai-field="timeoutSeconds"]')).toHaveValue('900');
  await expect(editor.locator('[data-backend-id="local"] [data-ai-field="numCtx"]')).toHaveValue('32768');
  await editor.locator('[data-backend-id="local"] [data-ai-field="timeoutSeconds"]').fill('900');
  await editor.locator('[data-backend-id="local"] [data-ai-field="numCtx"]').fill('65536');
  await editor.locator('[data-ai-action="add"]').click();
  const added = editor.locator('.ai-backend-row').last();
  await added.locator('[data-ai-field="models"]').fill('first-model, second-model');
  await added.locator('[data-ai-action="up"]').click();
  await page.locator('#svc-field-LLS_AI_CONTEXT_ROUNDS').fill('5');
  await page.locator('#svc-save').click();
  await expect(page.locator('#svc-status')).toContainText('Saved');
  let settings = await (await page.request.get(srv.baseUrl + '/api/v1/service-config')).json();
  let backends = JSON.parse(settings.values.LLS_AI_BACKENDS);
  expect(backends.map(backend => backend.type)).toEqual(['openai', 'ollama']);
  expect(backends[0].models).toEqual(['first-model', 'second-model']);
  expect(backends[1].tokenConfigured).toBe(true);
  expect(backends[1].timeoutMs).toBe(900_000);
  expect(backends[1].numCtx).toBe(65_536);
  expect(settings.values.LLS_AI_CONTEXT_ROUNDS).toBe('5');
  await editor.locator('.ai-backend-row').last().locator('[data-ai-action="clear"]').click();
  await page.locator('#svc-save').click();
  await expect(editor.locator('.ai-backend-row').last().locator('[data-ai-field="token"]')).toHaveAttribute('placeholder', 'Not configured');
  settings = await (await page.request.get(srv.baseUrl + '/api/v1/service-config')).json();
  backends = JSON.parse(settings.values.LLS_AI_BACKENDS);
  expect(backends[1].tokenConfigured).toBe(false);
  expect(JSON.stringify(settings)).not.toContain('provider-private-token');
});

test("settings open populated Service first with Loki second and dedicated AI, GitHub and Copilot tabs", async ({ page }) => {
  await page.locator('#settings-btn').click();
  await expect(page.locator('.stab')).toHaveText(['Service', 'Loki', 'AI', 'GitHub', 'Copilot']);
  await expect(page.locator('.stab[data-stab="svc"]')).toHaveClass(/active/);
  await expect(page.locator('#svc-field-LLS_HTTP_PORT')).toBeVisible();
  await expect(page.locator('#svc-fields .field-row')).not.toHaveCount(0);
  const settings = await (await page.request.get(srv.baseUrl + '/api/v1/service-config')).json();
  expect(JSON.stringify(settings)).not.toContain('/tmp/lls-e2e-');
  await expect(page.locator('#svc-field-LLS_DB_PATH, #svc-field-LLS_SERVICE_ENV, #svc-field-LLS_DATA_DIR')).toHaveCount(0);
  for (const field of settings.schema) {
    const control = page.locator(`#svc-field-${field.key}`);
    await expect(control).toHaveCount(1);
    if (field.type === 'ai-backends') await expect(control).toHaveClass(/ai-backends/);
    else await expect(control).toHaveAttribute('type', field.type === 'boolean' ? 'checkbox' : field.type);
    if (field.readOnly) await expect(control).toHaveAttribute('readonly', '');
  }
  await page.locator('#svc-field-LLS_RETENTION_DAYS').fill('9');
  await page.locator('.stab[data-stab="ai"]').click();
  await expect(page.locator('#svc-field-LLS_AI_ENABLED')).toHaveAttribute('type', 'checkbox');
  await expect(page.locator('#svc-field-LLS_AI_BACKENDS')).toBeVisible();
  await page.locator('.stab[data-stab="github"]').click();
  await expect(page.locator('#svc-field-LLS_GITHUB_TOKEN')).toHaveAttribute('type', 'password');
  await expect(page.locator('#svc-field-LLS_AUTO_CREATE_ISSUES')).toHaveAttribute('type', 'checkbox');
  await page.locator('.stab[data-stab="svc"]').click();
  await expect(page.locator('#svc-field-LLS_RETENTION_DAYS')).toHaveValue('9');
});

for (const width of [320, 390, 768]) {
  test(`mobile views fit at ${width}px with an accessible source drawer`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const mobile = width <= 900;
    await page.route('**/api/v1/controllers', route => route.fulfill({ json: { items: [{ ip: '192.0.2.25', name: 'Long controller name for a small display', hostname: 'controller-with-a-long-hostname.local', groups: [{ name: 'Long controller group name' }], gitVersion: 'V1.0.0-123-feature-with-a-long-branch-name', reachable: true, loggingEnabled: true }] } }));
    await page.route('**/api/v1/crashes?*', route => route.fulfill({ json: { total: 1, items: [{ id: 1, ip: '192.0.2.25', boot: 2, receivedAt: new Date().toISOString(), logAvailable: false, summary: 'A long decoded crash summary containing a firmware source location and exception details' }] } }));
    const menu = page.locator('#sources-toggle');
    if (mobile) {
      await expect(menu).toBeVisible();
      await expect(menu).toHaveAttribute('aria-expanded', 'false');
      await menu.click();
      await expect(page.locator('#sources-panel')).toHaveClass(/drawer-open/);
      await expect(page.locator('#sources-close')).toBeFocused();
    }
    await page.locator('.source-item').first().click();
    if (mobile) await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.log-row')).toHaveCount(15);
    const fits = selector => page.locator(selector).evaluateAll(elements => elements.filter(element => element.getBoundingClientRect().width > 0).every(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.left >= -1 && bounds.right <= innerWidth + 1;
    }));
    expect(await fits('#workspace-panel, #log-toolbar, #log-toolbar button, #log-toolbar label, .log-row')).toBe(true);
    await page.locator('.tab[data-tab="controllers"]').click();
    await expect(page.locator('.ctrl-card')).toHaveCount(1);
    expect(await fits('#controllers-panel, .ctrl-card, .ctrl-actions, .ctrl-log-received')).toBe(true);
    await page.locator('.tab[data-tab="crashes"]').click();
    await expect(page.locator('.crash-row')).toHaveCount(1);
    await expect(page.locator('.crash-view-log')).toHaveCount(0);
    expect(await fits('.crash-row, .crash-row .col-actions')).toBe(true);
    await page.evaluate(async () => {
      const { openCrashModal } = await import('/js/crash.js');
      openCrashModal({ id: 1, sourceIp: '192.0.2.1', crashDecode: 'PC=0x40201000\n\n--- AI Analysis ---\n## Final analysis\nA long source location /build/source/components/controller/long_filename.cpp:123\n```cpp\nvoid long_function_name() { call_with_long_arguments(); }\n```' });
    });
    expect(await fits('#crash-modal, #crash-modal-header, #crash-modal-body')).toBe(true);
    await expect(page.locator('#crash-close-btn')).toBeVisible();
    await page.locator('#crash-raw-toggle').check();
    await expect(page.locator('#crash-modal-body')).toHaveClass(/raw-text/);
    await page.locator('#crash-close-btn').click();
    if (mobile) {
      await menu.click();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveAttribute('aria-expanded', 'false');
      await expect(menu).toBeFocused();
    }
  });
}

test("per-controller firmware updates use the new catalogue flow and require verified completion", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/v1/controllers', route => route.fulfill({ json: { firmwareUpdatesEnabled: true, items: [{ ip: '192.0.2.50', name: 'Fixture controller', groups: [], reachable: true, gitVersion: 'V1.0-1-develop', buildType: 'debug' }] } }));
  const versions = [{ version: 'V1.0-2-develop', soc: 'esp8266', branch: 'develop', type: 'debug', url: 'https://lightinator.de/rom.bin', comment: '<img src=x onerror=alert(1)> release notes' }];
  await page.route('**/api/v1/controllers/192.0.2.50/firmware?*', route => route.fulfill({ json: { current: { version: 'V1.0-1-develop', soc: 'esp8266', type: 'debug' }, branches: ['develop'], types: ['debug'], branch: 'develop', type: 'debug', versions } }));
  let submitted = false;
  await page.route('**/api/v1/controllers/192.0.2.50/firmware', route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ branch: 'develop', type: 'debug', version: 'V1.0-2-develop', password: 'ui-private-password' });
    submitted = true;
    return route.fulfill({ status: 202, json: { id: 'job', ip: '192.0.2.50', version: versions[0].version, state: 'updating', message: 'Downloading and flashing' } });
  });
  await page.route('**/api/v1/controllers/192.0.2.50/firmware/job', route => route.fulfill({ json: { id: 'job', ip: '192.0.2.50', version: versions[0].version, state: 'succeeded', message: 'Verified installed firmware V1.0-2-develop' } }));
  await page.locator('.tab[data-tab="controllers"]').click();
  await page.locator('.ctrl-update-btn').click();
  await expect(page.locator('#firmware-version')).toHaveValue(versions[0].version);
  await expect(page.locator('#firmware-comment img')).toHaveCount(0);
  await expect(page.locator('#firmware-comment')).toContainText('<img');
  const bounds = await page.locator('#firmware-dialog').boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  await page.locator('#firmware-password').fill('ui-private-password');
  await page.locator('#firmware-start').click();
  expect(submitted).toBe(false);
  await expect(page.locator('#firmware-confirm-text')).toContainText('192.0.2.50');
  await page.locator('#firmware-install').click();
  await expect(page.locator('#firmware-progress')).toHaveText('Installed V1.0-2-develop');
  await expect(page.locator('#firmware-status')).toContainText('Verified installed firmware');
  await expect(page.locator('#firmware-password')).toHaveValue('');
  expect(submitted).toBe(true);
});

test("firmware controls are opt-in and failed updates are not displayed as installed", async ({ page }) => {
  await page.route('**/api/v1/controllers', route => route.fulfill({ json: { firmwareUpdatesEnabled: false, items: [{ ip: '192.0.2.51', name: 'Fixture', groups: [], reachable: true }] } }));
  await page.locator('.tab[data-tab="controllers"]').click();
  await expect(page.locator('.ctrl-update-btn')).toBeDisabled();
  await page.unroute('**/api/v1/controllers');
  await page.route('**/api/v1/controllers', route => route.fulfill({ json: { firmwareUpdatesEnabled: true, items: [{ ip: '192.0.2.51', name: 'Fixture', groups: [], reachable: true }] } }));
  await page.route('**/api/v1/controllers/192.0.2.51/firmware?*', route => route.fulfill({ json: { current: { version: 'V1.0-1-develop', soc: 'esp8266', type: 'debug' }, branches: ['develop'], types: ['debug'], branch: 'develop', type: 'debug', versions: [{ version: 'V1.0-2-develop', soc: 'esp8266', branch: 'develop', type: 'debug', url: 'https://lightinator.de/rom.bin' }] } }));
  await page.route('**/api/v1/controllers/192.0.2.51/firmware', route => route.fulfill({ status: 202, json: { id: 'failed-job', ip: '192.0.2.51', version: 'V1.0-2-develop', state: 'submitting', message: 'Sending update' } }));
  await page.route('**/api/v1/controllers/192.0.2.51/firmware/failed-job', route => route.fulfill({ json: { id: 'failed-job', ip: '192.0.2.51', version: 'V1.0-2-develop', state: 'failed', message: 'Controller OTA authentication failed' } }));
  await page.evaluate(async () => { await (await import('/js/controllers.js')).loadControllers(); });
  await page.locator('.ctrl-update-btn').click();
  await expect(page.locator('#firmware-start')).toBeEnabled();
  await page.locator('#firmware-start').click();
  await page.locator('#firmware-install').click();
  await expect(page.locator('#firmware-progress')).toHaveText('Update failed');
  await expect(page.locator('#firmware-status')).toContainText('authentication failed');
});

test("live tail caps retained rows and keeps older rows loadable", async ({ page }) => {
  const capSrv = await startServer();
  try {
    const line = (i) => `<14>lightinator app: nonce:777 ${1000 + i} nonce 777 message ${i}`;
    const lines = Array.from({ length: 300 }, (_, i) => line(i));
    await capSrv.sendSyslog(lines.slice(0, 150));

    await page.goto(capSrv.baseUrl + "/");
    // cap must be set before logs.js is (re)loaded
    await page.evaluate(() => localStorage.setItem("lls-max-rows", "200"));
    await page.reload();
    await page.locator(".source-item").click();
    await expect(page.locator(".log-row")).toHaveCount(150);

    await capSrv.sendSyslog(lines.slice(150));
    await page.evaluate(async () => { await window.fetchLogs(); });

    // window slid: oldest rows dropped from DOM/memory but still loadable
    await expect(page.locator(".log-row")).toHaveCount(200);
    await expect(page.locator("#pager-info")).toHaveText("Showing last 200 of 300");
    await expect(page.locator("#load-older-btn")).toBeVisible();
    const ids = await page.evaluate(async () => (await import("/js/logs.js")).getRows().map((r) => r.id));
    expect(ids.length).toBe(200);
    expect(ids[199] - ids[0]).toBe(199);

    await page.locator("#load-older-btn").click();
    await expect(page.locator("#pager-info")).toHaveText(/Showing last \d+ of 300|All 300 entries/);
    expect(await page.evaluate(async () => (await import("/js/logs.js")).getRows().length)).toBeGreaterThan(200);
  } finally {
    await capSrv.stop();
    await page.evaluate(() => localStorage.removeItem("lls-max-rows"));
  }
});

test("tail catch-up is bounded by per-IP rows, not the global id gap", async ({ page }) => {
  const capSrv = await startServer();
  try {
    const line = (i) => `<14>lightinator app: nonce:888 ${1000 + i} nonce 888 message ${i}`;
    await capSrv.sendSyslog(Array.from({ length: 50 }, (_, i) => line(i)));

    await page.goto(capSrv.baseUrl + "/");
    await page.locator('.source-item[data-ip="127.0.0.1"]').click();
    await expect(page.locator(".log-row")).toHaveCount(50);
    const lastId = await page.evaluate(async () => {
      const rows = (await import("/js/logs.js")).getRows();
      return rows[rows.length - 1].id;
    });

    // Other controllers advance the global id counter far beyond MAX_ROWS
    // while this IP gains only a single new row.
    const row = {
      id: lastId + 10000, receivedAt: new Date().toISOString(), sourceIp: "127.0.0.1",
      priority: 14, tag: "lightinator", app: "app", message: "single new row",
      raw: "single new row", boot: 1, crashRaw: null, crashDecode: null,
    };
    await page.route("**/api/v1/logs?*", (route) =>
      route.fulfill({ json: { items: [row], total: 51, nextBefore: row.id, nextAfter: null } }));
    await page.evaluate(() => window.fetchLogs());
    await page.unroute("**/api/v1/logs?*");

    // retained history must survive: 50 old rows plus the one new row
    await expect(page.locator(".log-row")).toHaveCount(51);
    await expect(page.locator(".log-row").last()).toContainText("single new row");
  } finally {
    await capSrv.stop();
  }
});

// Serve a synthetic contiguous log dataset (ids 1..total) for one IP,
// mirroring storage.getLogs cursor semantics, so tests can page far beyond
// what the UDP fixture provides.
async function routeSyntheticLogs(page, total = 1000) {
  const mkRow = (id) => ({
    id, receivedAt: new Date(1700000000000 + id * 1000).toISOString(), sourceIp: "127.0.0.1",
    priority: 14, tag: "lightinator", app: "app", message: `row ${id}`,
    raw: `row ${id}`, boot: 1, crashRaw: null, crashDecode: null,
  });
  await page.route("**/api/v1/logs?*", (route) => {
    const url = new URL(route.request().url());
    const limit = Number(url.searchParams.get("limit") || 200);
    const before = Number(url.searchParams.get("before") || 0);
    const from = Number(url.searchParams.get("from") || 0);
    let start, end; // inclusive id range
    if (from > 0) { start = from; end = Math.min(total, from + limit - 1); }
    else if (before > 0) { end = before - 1; start = Math.max(1, end - limit + 1); }
    else { end = total; start = total - limit + 1; }
    const items = [];
    for (let id = start; id <= end; id++) items.push(mkRow(id));
    route.fulfill({ json: {
      items, total,
      nextBefore: start > 1 ? start : null,
      nextAfter: from > 0 ? (end < total ? end + 1 : null) : (before > 0 ? before : null),
    } });
  });
}

test("scrolling up through history enforces the hard cap and keeps newer rows reachable", async ({ page }) => {
  // Synthetic 1000-row dataset so the window can grow past HARD_MAX_ROWS (3x cap).
  try {
    await routeSyntheticLogs(page);
    // cap must be set before logs.js is (re)loaded
    await page.evaluate(() => localStorage.setItem("lls-max-rows", "200"));
    await page.reload();
    await page.locator('.source-item[data-ip="127.0.0.1"]').click();
    await expect(page.locator(".log-row")).toHaveCount(200); // ids 801..1000
    // Collapse the rows so the list never becomes scrollable: no scroll events
    // fire, so the scroll handler cannot race the direct fetchLogs calls below.
    await page.addStyleTag({ content: "#log-list .log-row { display: none; }" });

    const loadOlder = (b) => page.evaluate((before) => window.fetchLogs({ before, mode: "older" }), b);
    await loadOlder(801); // 601..1000
    await loadOlder(601); // 401..1000 - exactly at the hard limit (600)
    expect(await page.evaluate(async () => (await import("/js/logs.js")).getRows().length)).toBe(600);
    await loadOlder(401); // 201..1000 would exceed the hard limit -> newest rows trimmed

    await expect(page.locator("#pager-info")).toContainText("(history)");
    await expect(page.locator("#jump-end-btn")).toBeVisible();
    const state = await page.evaluate(async () => {
      const m = await import("/js/logs.js");
      return { ids: m.getRows().map((r) => r.id), cursors: m.getCursors() };
    });
    // newest rows were discarded back down to the hard limit...
    expect(state.ids[0]).toBe(201);
    expect(state.ids[state.ids.length - 1]).toBe(800);
    // ...but stay reachable: nextAfter points at the first dropped row,
    // exactly what the scroll-down handler passes to fetchLogs
    expect(state.cursors.nextAfter).toBe(801);
    await page.evaluate((from) => window.fetchLogs({ from, mode: "newer" }), state.cursors.nextAfter);
    const ids = await page.evaluate(async () => (await import("/js/logs.js")).getRows().map((r) => r.id));
    expect(ids[ids.length - 1]).toBe(1000);
  } finally {
    await page.unroute("**/api/v1/logs?*");
    await page.evaluate(() => localStorage.removeItem("lls-max-rows"));
  }
});

// Helpers for the scroll-anchoring tests: read the topmost (partially)
// visible row and its on-screen position inside the browser.
const anchorProbe = `(() => {
  const list = document.getElementById("log-list");
  const rows = [...list.querySelectorAll(".log-row[data-id]")];
  const el = rows.find((r) => r.offsetTop + r.offsetHeight > list.scrollTop);
  return el ? { id: Number(el.dataset.id), screenTop: el.getBoundingClientRect().top } : null;
})()`;
const rowScreenTop = (page, id) => page.evaluate((rowId) => {
  const el = document.querySelector('.log-row[data-id="' + rowId + '"]');
  return el ? el.getBoundingClientRect().top : null;
}, id);

test("loading newer rows at the cap keeps the viewport anchored on visible rows", async ({ page }) => {
  try {
    await routeSyntheticLogs(page);
    await page.evaluate(() => localStorage.setItem("lls-max-rows", "200"));
    await page.reload();
    await page.locator('.source-item[data-ip="127.0.0.1"]').click();
    await expect(page.locator(".log-row")).toHaveCount(200); // ids 801..1000

    // Move into history (window 201..400) like a boot jump does.
    await page.evaluate(() => window.fetchLogs({ from: 201, mode: "jump" }));
    await expect
      .poll(() => page.evaluate(async () => (await import("/js/logs.js")).getCursors().nextAfter))
      .not.toBeNull();

    // Scroll to the window bottom; capture the topmost visible row before the
    // scroll handler fetches the next page (from=nextAfter).
    const anchor = await page.evaluate(`(() => {
      const list = document.getElementById("log-list");
      list.scrollTop = list.scrollHeight;
      return ${anchorProbe};
    })()`);
    expect(anchor).not.toBeNull();

    // The appended page must be trimmed behind the viewport, not in front of
    // it: the anchor row survives as the start of the kept window and the
    // rows dropped at the back are published via nextAfter.
    await expect
      .poll(() => page.evaluate(async () => (await import("/js/logs.js")).getCursors().nextAfter))
      .toBe(anchor.id + 200);
    expect(await page.evaluate(async () => (await import("/js/logs.js")).getRows().map((r) => r.id)))
      .toContain(anchor.id);
    // ...and it must not have moved on screen.
    expect(Math.abs((await rowScreenTop(page, anchor.id)) - anchor.screenTop)).toBeLessThanOrEqual(1);
  } finally {
    await page.unroute("**/api/v1/logs?*");
    await page.evaluate(() => localStorage.removeItem("lls-max-rows"));
  }
});

test("hard-cap trim while loading older history keeps the visible rows on screen", async ({ page }) => {
  try {
    await routeSyntheticLogs(page);
    await page.evaluate(() => localStorage.setItem("lls-max-rows", "200"));
    await page.reload();
    await page.locator('.source-item[data-ip="127.0.0.1"]').click();
    await expect(page.locator(".log-row")).toHaveCount(200); // ids 801..1000

    // Grow the window to the hard limit (401..1000) with direct older loads.
    const loadOlder = (b) => page.evaluate((before) => window.fetchLogs({ before, mode: "older" }), b);
    await loadOlder(801);
    await loadOlder(601);
    expect(await page.evaluate(async () => (await import("/js/logs.js")).getRows().length)).toBe(600);

    // Scroll to the top: the reader is now looking at rows 401... and the
    // scroll handler loads 201..400, pushing the window over the hard limit.
    const anchor = await page.evaluate(`(() => {
      const list = document.getElementById("log-list");
      list.scrollTop = 0;
      return ${anchorProbe};
    })()`);
    expect(anchor.id).toBe(401);

    await expect
      .poll(() => page.evaluate(async () => (await import("/js/logs.js")).getCursors().nextAfter))
      .toBe(801);
    const ids = await page.evaluate(async () => (await import("/js/logs.js")).getRows().map((r) => r.id));
    // only the newest rows beyond the hard limit were dropped...
    expect(ids[0]).toBe(201);
    expect(ids[ids.length - 1]).toBe(800);
    // ...and the row the reader was looking at did not move on screen.
    expect(Math.abs((await rowScreenTop(page, anchor.id)) - anchor.screenTop)).toBeLessThanOrEqual(1);
  } finally {
    await page.unroute("**/api/v1/logs?*");
    await page.evaluate(() => localStorage.removeItem("lls-max-rows"));
  }
});

test("log list recovers after a transient fetch failure", async ({ page }) => {
  await page.locator('.source-item[data-ip="127.0.0.1"]').click();
  await expect(page.locator(".log-row")).toHaveCount(15);

  await page.route("**/api/v1/logs?*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "not json" }));
  await page.evaluate(() => window.fetchLogs());
  await expect(page.locator("#log-list .empty")).toContainText("Error");
  await page.unroute("**/api/v1/logs?*");

  // the next poll returns rows identical to the retained ones;
  // the list must still re-render to replace the error
  await page.evaluate(() => window.fetchLogs());
  await expect(page.locator(".log-row")).toHaveCount(15);
});
