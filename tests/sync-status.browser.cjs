// Run with Playwright and Chromium installed: node --test tests/sync-status.browser.cjs
const assert = require("node:assert/strict");
const path = require("node:path");
const {test, before, after} = require("node:test");
const tools = process.env.EPIX_BROWSER_TEST_TOOLS;
const {chromium} = require(tools ? path.join(tools, "playwright") : "playwright");

let browser;
before(async () => {
  browser = await chromium.launch({headless: true, executablePath: process.env.EPIX_CHROMIUM_PATH});
});
after(async () => { if (browser) await browser.close(); });

// Load the actual dashboard in its iframe. The wrapper deliberately sends
// the immediate "Updated" acknowledgement before any peer has answered.
const wrapper = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{margin:0}iframe{width:100%;height:100vh;border:0}</style>
<script>
  const rows = ["dash", "post", "talk"].map(address => ({
    address, content: {title: address}, settings: {serving: true, peers: 10, size: 1234},
    size_limit: 10, tasks: 0, peers: 11, sync_status: "waiting"
  }));
  window.requests = [];
  window.subscriptions = 0;
  window.push = (cmd, params) => document.querySelector("iframe").contentWindow.postMessage({cmd, params}, location.origin);
  const serverInfo = {version:"1.0", plugins:[], user_settings:{}, network_status:{reachable:true}, language:"en"};
  window.peerCount = (connected_peers, i2p, status = "Always") => push("setServerInfo", {
    ...serverInfo, connected_peers, connections: 9,
    network_status: {private_mode:true, reachable:false, tor:{enabled:true, status, reachable:false}, i2p}
  });
  window.statusFor = (address, sync_status, fields = {}) => {
    const row = rows.find(item => item.address === address);
    row.sync_status = sync_status;
    push("setSiteInfo", {...row, ...fields});
  };
  addEventListener("message", ({source, data}) => {
    const {cmd, params, id} = data;
    if (cmd === "innerReady") return push("wrapperOpenedWebsocket");
    // An existing bare-string grant stays silent. A fresh grant can answer
    // before the preferences used to construct the first Xite rows arrive.
    if (cmd === "wrapperPermissionAdd" && innerWidth < 390) return;
    if (cmd === "siteUpdate") requests.push(params);
    if (cmd === "channelJoinAllsite") subscriptions++;
    const results = {
      serverInfo, wrapperPermissionAdd: "ok",
      chartDbQuery: params === "SELECT * FROM type" ? [{type_id:1, name:"peer"}, {type_id:2, name:"connection"}, {type_id:3, name:"site_peer"}] :
        params === "SELECT * FROM site" ? [{site_id:1, address:"post"}, {site_id:2, address:"talk"}] :
        Array.isArray(params) && params[1]?.type_ids?.includes(3) ? [
          {type_id:3, site_id:1, value:8, sum:88}, {type_id:3, site_id:2, value:14, sum:42}
        ] :
        Array.isArray(params) && params[1]?.type_ids?.includes(2) ? [{type_id:1, value:22}, {type_id:2, value:0}] : [],
      announcerStats: {seed: {status:"announced", num_request:1, num_success:1}},
      siteInfo: rows[0], siteList: rows, userGetSettings: {}, siteUpdate: "Updated"
    };
    source.postMessage({cmd:"response", to:id, result:results[cmd] || []}, location.origin);
  });
</script><iframe src="/index.html"></iframe>`;

for (const width of [320, 360, 390, 1280]) {
  test("cold launch, manual updates, partial success and reconnect at " + width + "px", async t => {
    const page = await browser.newPage({
      viewport: {width, height: 780}, hasTouch: width < 500, isMobile: width < 500,
      colorScheme: width === 390 ? "dark" : "light"
    });
    t.after(() => page.close());
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    // Everything, including the fixture wrapper, comes from this checkout.
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== "http://localhost") return route.abort();
      if (url.pathname === "/") return route.fulfill({contentType:"text/html", body:wrapper});
      if (!/^\/(index\.html|(?:js|css|img|chartjs)\/[\w./-]+)$/.test(url.pathname)) return route.abort();
      return route.fulfill({path: path.join(__dirname, "..", url.pathname)});
    });
    await page.goto("http://localhost/");
    const frame = page.frames().find(frame => frame.parentFrame());
    const visible = selector => frame.locator(selector).first().waitFor({state:"visible", timeout:6000});
    const header = frame.locator(".health-chip .sstate");
    const checkLayout = async () => {
      assert.equal(await frame.evaluate(() => innerWidth), width);
      assert.equal(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await frame.locator(".sync-status, .health-chip .speers").count(), 0);
      assert.doesNotMatch(await frame.locator("#SiteList").innerText(), /checking|waiting for peers|queued/i);
      const clipped = await frame.locator(".health-chip, .message.visible").evaluateAll(nodes =>
        nodes.filter(node => node.scrollWidth > node.clientWidth).map(node => node.innerText));
      assert.deepEqual(clipped, []);
    };
    await visible('.peers[title="Waiting for peers"] .queue');
    assert.equal(await frame.locator(".queue").count(), 3);
    assert.equal(await frame.locator(".pglyph").count(), 0);
    await checkLayout();
    const activate = selector => width < 500 ? frame.locator(selector).tap() : frame.locator(selector).click();
    await activate('[href="#Menu"]');
    await activate('[href="#UpdateAll"]');
    await visible('.peers[title="Queued"] .queue');
    assert.equal(await frame.locator(".queue").count(), 3);
    await checkLayout();
    assert.equal(await frame.locator(".message.visible.done").count(), 0);
    await page.evaluate(() => {
      statusFor("dash", "checked", {event:["updated", true], update_applied:false, ...requests.find(r => r.address === "dash")});
      statusFor("talk", "checking", {event:["checking", true]});
      statusFor("post", "failed", {event:["updated", true], content_updated:false, ...requests.find(r => r.address === "post")});
    });
    await visible('[data-key="talk"] .pring.on.spin');
    await checkLayout();
    assert.equal(await frame.locator('[data-key="post"] .message.visible').innerText().then(text => text.toLowerCase()), "update failed");
    await page.evaluate(() => statusFor("talk", "checked", {
      event:["updated", true], update_applied:true, ...requests.find(r => r.address === "talk")
    }));
    await visible(".message.done.visible");
    assert.equal(await frame.locator(".message.done.visible").count(), 1);
    await activate(".health-chip");
    await visible(".health-back");
    await checkLayout();
    await activate(".health-back");
    await page.evaluate(() => push("wrapperClosedWebsocket"));
    await header.filter({hasText:"Reconnecting"}).waitFor({state:"attached"});
    await page.evaluate(() => {
      rows.find(row => row.address === "post").sync_status = "waiting";
      push("wrapperOpenedWebsocket");
    });
    await visible('[data-key="post"] .queue');
    assert.equal(await page.evaluate(() => subscriptions), 2);
    // Brief outages can produce an open without a preceding close.
    await page.evaluate(() => {
      rows.find(row => row.address === "post").sync_status = "checked";
      push("wrapperOpenedWebsocket");
    });
    await frame.locator(".queue").waitFor({state:"detached", timeout:3000});
    assert.equal(await page.evaluate(() => subscriptions), 3);
    assert.equal(await page.evaluate(() => requests.length), 3);
    const expectNetwork = async n => {
      await page.evaluate(peers => peerCount(peers), n);
      const text = n ? "Healthy" : "Connecting…";
      await header.filter({hasText: text}).waitFor({state:"attached", timeout:5000});
      assert.equal(await frame.locator(".health-chip").textContent(), text);
      await checkLayout();
    };
    await page.evaluate(() => peerCount(0, {enabled:true, phase:"Starting…"}, "Bootstrapping"));
    await header.filter({hasText:"Starting…"}).waitFor({state:"attached", timeout:5000});
    assert.equal(await header.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true,
      "the startup label fits next to the dashboard title");
    await expectNetwork(0);
    await activate(".health-chip");
    const connections = frame.locator(".hcard-connections");
    await connections.waitFor({state:"visible"});
    assert.doesNotMatch(await connections.innerText(), /Peers connected/);
    assert.match(await connections.innerText(), /Tor\s*Ready/);
    assert.doesNotMatch(await connections.innerText(), /Online/);
    assert.equal(await header.textContent(), "Connecting…");
    await activate(".health-back");
    await expectNetwork(12);
    // A healthy private node cannot verify the route of a Chromium tab.
    await visible(".health-chip .sic.warn-ink");
    const route = async (on, nodeTor = true) => {
      await page.evaluate(({on, nodeTor}) => push("setServerInfo", {
        ...serverInfo, connected_peers: 12, epix_browser: true, browser_tor_clearnet: on,
        network_status: {private_mode: nodeTor, tor: {enabled: nodeTor, status: nodeTor ? "Always" : "Disabled"}}
      }), {on, nodeTor});
      await visible(".health-chip .sic." + (on ? "ok-ink" : "warn-ink"));
      assert.equal(await header.textContent(), "Healthy");
    };
    await route(true);
    await route(false, false);
    await route(true);
    await route(false);
    await activate(".health-chip");
    const warning = frame.locator(".wtitle").filter({hasText: "Check your browser's routing"});
    await warning.waitFor({state: "visible", timeout: 3000});
    assert.equal(await frame.locator(".hcard-warnings .wrestart").count(), 0);
    await route(true);
    await warning.waitFor({state: "detached", timeout: 3000});
    await activate(".health-back");
    // The 11 saved peers in each row are independent of live hosting.
    const hosts = frame.locator('[data-key="post"] .peers');
    assert.equal(await hosts.count(), 0);
    await page.evaluate(() => statusFor("post", "checked", {connected_peers: 2}));
    await hosts.waitFor({state: "visible", timeout: 3000});
    assert.equal((await hosts.innerText()).trim(), "2");
    assert.equal(await frame.locator('[data-key="talk"] .peers').count(), 0);
    await expectNetwork(0);
    await hosts.waitFor({state: "detached", timeout: 3000});
    await expectNetwork(12);
    assert.equal(await hosts.count(), 0, "reconnecting alone cannot restore a host count");
    await page.evaluate(() => statusFor("post", "checked", {connected_peers: 1}));
    await hosts.waitFor({state: "visible", timeout: 3000});
    await page.evaluate(() => push("setServerInfo", {...serverInfo, offline: true}));
    await header.filter({hasText: "Offline mode"}).waitFor();
    assert.equal(await hosts.count(), 0);
    await expectNetwork(12);
    assert.equal(await hosts.count(), 0, "leaving offline mode requires fresh per-Xite evidence");
    for (const phase of ["checking", "updating"]) {
      await page.evaluate(phase => statusFor("post", phase, {connected_peers: 2}), phase);
      const message = frame.locator('[data-key="post"] .message.visible');
      if (phase === "checking") {
        await visible('[data-key="post"] .pring.on.spin .pglyph');
        assert.equal(await message.count(), 0);
      } else {
        await message.waitFor({state:"visible", timeout:3000});
      }
      await checkLayout();
      const box = await hosts.boundingBox();
      const pill = phase === "updating" ? await message.boundingBox() : null;
      const glyph = await hosts.locator(".pglyph").boundingBox();
      assert.ok(box && glyph && glyph.width > 0, "host count and icon stay visible during " + phase);
      assert.ok((!pill || pill.x + pill.width <= box.x) && box.x + box.width <= width);
      assert.equal(await hosts.evaluate(el => {
        const details = el.closest(".details");
        return details.scrollWidth <= details.clientWidth;
      }), true);
    }
    await page.evaluate(() => statusFor("post", "checked", {connected_peers: 0}));
    await hosts.waitFor({state: "detached", timeout: 3000});
    assert.equal(await header.textContent(), "Healthy");
    assert.match(await frame.locator(".health-chip").getAttribute("aria-label"), /Healthy · Tor/);
    await activate(".health-chip");
    const card = frame.locator(".hcard-connections");
    await card.waitFor({state:"visible"});
    assert.doesNotMatch(await card.innerText(), /Peers connected/);
    assert.doesNotMatch(await card.innerText(), /Inbound connections/);
    assert.match(await card.innerText(), /Tor\s*Ready/);
    assert.doesNotMatch(await card.innerText(), /always/i);
    const routing = frame.getByRole("switch", {name: "Private mode (Tor/I2P only)"});
    assert.equal(await routing.getAttribute("aria-checked"), "true");
    const phase = "Failed: protocol: i2p reseed failed: " + "x".repeat(180);
    await page.evaluate(phase => peerCount(12, {enabled:true, reachable:false, phase}), phase);
    const summary = card.locator(".conerror summary");
    await summary.waitFor({state:"visible", timeout:3000});
    assert.match(await summary.innerText(), /Couldn’t start/);
    assert.equal(await header.textContent(), "Healthy");
    assert.equal(await card.locator(".conreason").isVisible(), false);
    await activate(".conerror summary");
    await visible(".conreason");
    assert.equal(await card.locator(".conreason").textContent(), phase);
    assert.equal(await card.evaluate(el => {
      const row = el.querySelector(".conerror summary");
      const name = row.querySelector(".conname").getBoundingClientRect();
      const status = row.querySelector(".constat").getBoundingClientRect();
      return name.right < status.left && status.right <= el.getBoundingClientRect().right &&
        [...el.querySelectorAll(".conerror, .conreason, .conrow, .constat")].every(
          node => node.scrollWidth <= node.clientWidth + 1
        );
    }), true, "the I2P name and warning stay separate and the error wraps inside the card");
    await page.evaluate(() => peerCount(12, {enabled:true, reachable:true, phase:"Ready"}));
    await summary.waitFor({state:"detached", timeout:3000});
    assert.match(await card.innerText(), /I2P\s*Ready/);
    assert.match(await frame.locator(".health-chip").getAttribute("aria-label"), /Healthy · Tor · I2P/);
    await page.evaluate(() => peerCount(12, {enabled:true, reachable:false, phase:"Ready"}, "Bootstrapping"));
    await card.locator(".constat").filter({hasText:"Bootstrapping"}).waitFor({timeout:3000});
    assert.equal(await header.textContent(), "Healthy");
    assert.equal(await frame.locator(".health-chip").getAttribute("aria-label"), "Network health · Healthy · I2P");
    assert.equal(await routing.getAttribute("aria-checked"), "true");
    await activate(".health-back");
    if (width < 500) await activate('[href="#Menu"]');
    await activate('[href="?Stats"]:visible');
    const tile = frame.locator(".stattile").filter({hasText:"Peers connected"}).locator(".v");
    await frame.locator(".Chart .pval").filter({hasText:"0 at last sample"}).waitFor({timeout:3000});
    const known = frame.locator(".Chart .fact").filter({hasText: "Known peers"});
    assert.match(await known.innerText(), /Known peers\s*22/i);
    await activate('.xr-order[href="#site_peer"]');
    await visible('.xr-order.active[href="#site_peer"]');
    await visible(".xr-row .xr-val");
    assert.deepEqual(await frame.locator(".xr-row .xr-name").allTextContents(), ["talk", "post"]);
    assert.deepEqual(await frame.locator(".xr-row .xr-val").allTextContents(), ["14", "8"]);
    assert.equal(await frame.locator(".XiteRank").evaluate(el => el.scrollWidth <= el.clientWidth), true);
    assert.equal(await tile.innerText(), "12");
    await page.evaluate(() => peerCount(1));
    await tile.filter({hasText: /^1$/}).waitFor();
    assert.equal(await tile.innerText(), "1");
    await page.evaluate(() => peerCount(0));
    await tile.filter({hasText: /^0$/}).waitFor();
    assert.equal(await tile.innerText(), "0");
    await page.evaluate(() => push("wrapperClosedWebsocket"));
    await tile.filter({hasText: "–"}).waitFor({timeout:3000});
    assert.equal(await tile.innerText(), "–");
    assert.equal(await frame.locator(".Chart .fact").filter({hasText:"Tor"}).count(), 0);
    assert.deepEqual(errors, []);
  });
}
