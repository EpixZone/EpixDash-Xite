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
  window.peerCount = connected_peers => push("setServerInfo", {
    ...serverInfo, connected_peers, connections: 9,
    network_status: {reachable:false, tor:{enabled:true, status:"Always", reachable:false}}
  });
  window.statusFor = (address, sync_status, fields = {}) => {
    const row = rows.find(item => item.address === address);
    row.sync_status = sync_status;
    push("setSiteInfo", {...row, ...fields});
  };
  addEventListener("message", ({source, data}) => {
    const {cmd, params, id} = data;
    if (cmd === "innerReady") return push("wrapperOpenedWebsocket");
    if (cmd === "wrapperPermissionAdd") return;
    if (cmd === "siteUpdate") requests.push(params);
    if (cmd === "channelJoinAllsite") subscriptions++;
    const results = {
      serverInfo,
      chartDbQuery: params === "SELECT * FROM type" ? [{type_id:1, name:"peer"}, {type_id:2, name:"connection"}] :
        Array.isArray(params) && params[1]?.type_ids?.includes(2) ? [{type_id:1, value:22}, {type_id:2, value:0}] : [],
      announcerStats: {seed: {status:"announced", num_request:1, num_success:1}},
      siteInfo: rows[0], siteList: rows, userGetSettings: {}, siteUpdate: "Updated"
    };
    source.postMessage({cmd:"response", to:id, result:results[cmd] || []}, location.origin);
  });
</script><iframe src="/index.html"></iframe>`;

for (const width of [320, 390, 1280]) {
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
    const summary = frame.locator(".sync-status");
    const until = async text => {
      try {
        await summary.filter({hasText: text}).waitFor({state:"visible", timeout:5000});
      } catch (e) {
        throw new Error([e.message, ...errors, await frame.locator("body").innerText()].join("\n"));
      }
      assert.equal(await frame.evaluate(() => innerWidth), width);
      assert.equal(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const clipped = await frame.locator(".sync-status, .message.visible").evaluateAll(nodes =>
        nodes.filter(node => node.scrollWidth > node.clientWidth).map(node => node.innerText));
      assert.deepEqual(clipped, []);
    };
    await until("3 waiting for peers");
    assert.equal(await frame.locator(".health-chip .sstate").textContent(), "Online");
    const activate = selector => width < 500 ? frame.locator(selector).tap() : frame.locator(selector).click();
    await activate('[href="#Menu"]');
    await activate('[href="#UpdateAll"]');
    await until("3 queued");
    assert.equal(await frame.locator(".message.visible.done").count(), 0);
    await page.evaluate(() => {
      statusFor("dash", "checked", {event:["updated", true], update_applied:false, ...requests.find(r => r.address === "dash")});
      statusFor("talk", "checking", {event:["checking", true]});
      statusFor("post", "failed", {event:["updated", true], content_updated:false, ...requests.find(r => r.address === "post")});
    });
    await until("1/3 Xites checked");
    assert.match(await summary.innerText(), /1 checking/);
    assert.match(await summary.innerText(), /1 failed/);
    assert.equal(await frame.locator('[data-key="post"] .message.visible').innerText().then(text => text.toLowerCase()), "update failed");
    await page.evaluate(() => statusFor("talk", "checked", {
      event:["updated", true], update_applied:true, ...requests.find(r => r.address === "talk")
    }));
    await until("2/3 Xites checked");
    assert.equal(await frame.locator(".message.done.visible").count(), 1);
    await activate(".health-chip");
    await until("1 failed");
    await activate(".health-back");
    await page.evaluate(() => push("wrapperClosedWebsocket"));
    await summary.waitFor({state:"hidden"});
    await page.evaluate(() => {
      rows.find(row => row.address === "post").sync_status = "waiting";
      push("wrapperOpenedWebsocket");
    });
    await until("1 waiting for peers");
    assert.equal(await page.evaluate(() => subscriptions), 2);
    // Brief outages can produce an open without a preceding close.
    await page.evaluate(() => {
      rows.find(row => row.address === "post").sync_status = "checked";
      push("wrapperOpenedWebsocket");
    });
    await until("3/3 Xites checked");
    assert.equal(await page.evaluate(() => subscriptions), 3);
    assert.equal(await page.evaluate(() => requests.length), 3);
    const count = frame.locator(".health-chip .speers");
    assert.equal(await count.count(), 0);
    const expectCount = async n => {
      await page.evaluate(peers => peerCount(peers), n);
      const text = n + (n === 1 ? " peer" : " peers");
      await count.filter({hasText: text}).waitFor({timeout:3000});
      assert.equal(await count.textContent(), text);
      assert.equal(await frame.locator(".health-chip").evaluate(el => el.scrollWidth <= el.clientWidth), true);
      assert.equal(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    };
    await expectCount(0);
    assert.equal(await frame.locator(".health-chip .sstate").textContent(), "Waiting for peers");
    await expectCount(12);
    assert.equal(await frame.locator(".health-chip .sstate").textContent(), "Online");
    // The 11 saved peers in each row are independent of live hosting.
    const hosts = frame.locator('[data-key="post"] .peers');
    assert.equal(await hosts.count(), 0);
    await page.evaluate(() => statusFor("post", "checked", {connected_peers: 2}));
    await hosts.waitFor({state: "visible", timeout: 3000});
    assert.equal((await hosts.innerText()).trim(), "2");
    assert.equal(await frame.locator('[data-key="talk"] .peers').count(), 0);
    for (const phase of ["checking", "updating"]) {
      await page.evaluate(phase => statusFor("post", phase, {connected_peers: 2}), phase);
      await until("1 " + phase);
      const message = frame.locator('[data-key="post"] .message.visible');
      await message.waitFor({state:"visible", timeout:3000});
      const box = await hosts.boundingBox();
      const pill = await message.boundingBox();
      const glyph = await hosts.locator(".pring").boundingBox();
      assert.ok(box && glyph && glyph.width > 0, "host count and icon stay visible during " + phase);
      assert.ok(pill.x + pill.width <= box.x && box.x + box.width <= width);
      assert.equal(await hosts.evaluate(el => {
        const details = el.closest(".details");
        return details.scrollWidth <= details.clientWidth;
      }), true);
    }
    await page.evaluate(() => statusFor("post", "checked", {connected_peers: 0}));
    await hosts.waitFor({state: "detached", timeout: 3000});
    assert.equal(await count.textContent(), "12 peers");
    await activate(".health-chip");
    const card = frame.locator(".hcard-connections");
    await card.waitFor({state:"visible"});
    assert.match(await card.innerText(), /Peers connected\s*12/);
    assert.match(await card.innerText(), /Inbound connections\s*Unavailable/);
    assert.match(await card.innerText(), /Tor\s*Online · always/);
    await activate(".health-back");
    if (width < 500) await activate('[href="#Menu"]');
    await activate('[href="?Stats"]:visible');
    const tile = frame.locator(".stattile").filter({hasText:"Peers connected"}).locator(".v");
    await frame.locator(".Chart .pval").filter({hasText:"0 at last sample"}).waitFor({timeout:3000});
    assert.equal(await tile.innerText(), "12");
    await expectCount(1);
    assert.equal(await tile.innerText(), "1");
    await expectCount(0);
    assert.equal(await tile.innerText(), "0");
    await page.evaluate(() => push("wrapperClosedWebsocket"));
    await count.waitFor({state:"hidden", timeout:3000});
    assert.equal(await tile.innerText(), "–");
    assert.equal(await frame.locator(".Chart .fact").filter({hasText:"Tor"}).count(), 0);
    assert.deepEqual(errors, []);
  });
}
