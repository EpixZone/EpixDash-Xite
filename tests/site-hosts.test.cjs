const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function fixture() {
  let reply;
  const Page = {
    settings: {favorite_sites: {}, sites_orderby: "peers"},
    server_info: {xites_lite: true},
    projector: {scheduleRender() {}},
    cmd(cmd, args, callback) { if (cmd === "siteList") reply = callback; }
  };
  const context = vm.createContext({
    Page, _: text => text, SiteFiles: class {}, LogMixin: {log() {}},
    setInterval() {}, setTimeout() {}, clearTimeout() {}
  });
  context.window = context;
  for (const name of ["lib/maquette", "utils/Time", "utils/Deferred", "utils/ItemList",
                      "Site", "SiteList", "FeedList"]) {
    const file = path.join(__dirname, "..", "js", name + ".js");
    vm.runInContext(fs.readFileSync(file, "utf8"), context, {filename: file});
  }
  context.h = context.maquette.h;
  Page.on_settings = new context.Deferred();
  Page.on_server_info = new context.Deferred();
  const list = Page.site_list = new context.SiteList();
  const welcome = Object.create(context.FeedList.prototype);
  function load(row) {
    Page.site_info = row;
    list.update();
    reply([row]);
    return list.sites_byaddress.dash;
  }
  return {Page, list, load, welcome, respond: rows => reply(rows)};
}

function row(count, extra = {}) {
  return {
    address: "dash", settings: {serving: true, peers: 100}, peers: 101,
    content: {title: "Dashboard"}, sync_status: "checked", connected_peers: count, ...extra
  };
}

function find(node, selector) {
  if (!node) return null;
  if (node.vnodeSelector === selector) return node;
  for (const child of node.children || []) {
    const match = find(child, selector);
    if (match) return match;
  }
  return null;
}

test("rows and welcome show only confirmed hosts, hiding old and invalid counts", () => {
  const {Page, load, welcome} = fixture();
  const site = load(row(3));
  const peers = site.renderConnectedPeers();
  assert.equal(peers.children[0].text, "3");
  assert.ok(find(peers, "span.pglyph"));
  assert.equal(peers.properties.title, "3 connected peers hosting this Xite");
  assert.equal(find(welcome.renderWelcome(), "b.peers").text, "3");
  Page.server_info.connected_peers = 0;
  assert.equal(site.renderConnectedPeers(), null);
  assert.equal(find(welcome.renderWelcome(), "div.served"), null);
  Page.server_info.connected_peers = 4;
  Page.disconnected = true;
  assert.equal(site.renderConnectedPeers(), null);
  Page.disconnected = false;
  for (const value of [0, undefined, null, -2, 1.2, "7", true, Infinity]) {
    load(row(value));
    assert.equal(site.renderConnectedPeers(), null);
    assert.equal(find(welcome.renderWelcome(), "div.served"), null);
  }
  load(row(4, {settings: {serving: false}}));
  assert.equal(site.renderConnectedPeers(), null);
  load(row(4, {settings: {peers: 120}}));
  assert.equal(find(welcome.renderWelcome(), "div.served"), null);
});

test("partial events do not copy an old count over a fresh snapshot", () => {
  const {list, load, respond} = fixture();
  const site = load(row(3));
  const progress = {address: "dash", event: ["file_added"], settings: {size: 5}, content: {}};
  for (const count of [0, 2]) {
    list.update();
    list.onSiteInfo(progress);
    list.onSiteInfo({...progress, settings: {size: 6}});
    respond([row(count)]);
    assert.equal(site.row.connected_peers, count);
    assert.equal(site.row.settings.size, 6);
  }
  list.update();
  list.onSiteInfo(row(1));
  list.onSiteInfo(progress);
  respond([row(4)]);
  assert.equal(site.row.connected_peers, 1);
});

test("disconnects invalidate pending hosts and missing rows have no welcome count", () => {
  const {Page, list, load, welcome, respond} = fixture();
  const site = load(row(3));
  list.update();
  list.onSiteInfo(row(2));
  list.clearHosts();
  respond([row(3)]);
  assert.equal(site.renderConnectedPeers(), null);
  list.update();
  list.clearHosts();
  list.onSiteInfo(row(1));
  respond([row(3)]);
  assert.equal(site.row.connected_peers, 1);
  Page.site_info = row(3);
  list.subscribe();
  respond([]);
  assert.equal(find(welcome.renderWelcome(), "div.served"), null);
});

test("checking without a connected host shows the ring alone", () => {
  const {load} = fixture();
  const site = load(row(0, {update_phase: "checking"}));
  const peers = site.renderConnectedPeers();
  assert.equal(peers.children.length, 1);
  assert.ok(find(peers, "span.mic.pring").properties.classes.spin);
  assert.equal(find(peers, "span.pglyph"), null);
  assert.equal(peers.properties.title, "Checking…");
});

test("file progress preserves the count and an explicit zero beats an older snapshot", () => {
  const {list, load, respond} = fixture();
  const site = load(row(3));
  const progress = {address: "dash", event: ["file_added", "data.json"], settings: {size: 5}, content: {}};
  list.onSiteInfo(progress);
  assert.equal(site.row.connected_peers, 3);
  list.update();
  list.onSiteInfo({...progress, connected_peers: 0});
  respond([row(3)]);
  assert.equal(site.renderConnectedPeers(), null);
  list.onSiteInfo(row(1));
  list.subscribe();
  assert.equal(site.renderConnectedPeers(), null);
});

test("a waiting row shows the hourglass, then a measured check uses the peer ring", () => {
  const {load} = fixture();
  const site = load(row(0, {sync_status: "waiting"}));
  const waiting = site.renderConnectedPeers();
  assert.ok(find(waiting, "span.mic.queue"));
  assert.equal(find(waiting, "span.pglyph"), null);
  assert.equal(find(waiting, "span.mic.pring"), null);
  assert.equal(waiting.properties["aria-label"], "Waiting for peers");
  site.setRow(row(2, {sync_status: "checking", progress: {done: 1, total: 2}}));
  const check = site.renderConnectedPeers();
  assert.equal(find(check, "span.mic.queue"), null);
  assert.ok(find(check, "span.pglyph"));
  assert.equal(find(check, "span.mic.pring").properties.classes.spin, false);
  assert.equal(Number(find(check, "circle.pring-fg").properties.styles["stroke-dashoffset"]), 21.99);
  site.setRow(row(2));
  assert.equal(find(site.renderConnectedPeers(), "span.mic.pring").properties.classes.on, false);
});
