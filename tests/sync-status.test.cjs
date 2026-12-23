const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function row(address, sync_status, extra = {}) {
  return {
    address, sync_status, content: {title: address},
    settings: {serving: true, peers: 15}, tasks: 0, peers: 16, ...extra
  };
}

function fixture() {
  const calls = [];
  const Page = {
    settings: {favorite_sites: {}},
    server_info: {network_status: {reachable: true}},
    announcer_stats: {seed: {status: "announced"}, pending: {status: "announcing"}},
    projector: {scheduleRender() {}},
    cmd(cmd, params, cb) { calls.push({cmd, params, cb}); }
  };
  const context = vm.createContext({
    Page, _: text => text, SiteFiles: class {}, LogMixin: {log() {}},
    Time: {timestamp: () => 1}, setInterval() {}, setTimeout() {}, clearTimeout() {},
    h(tag, props, children) { return {tag, props, children: children || props}; }
  });
  context.window = context;
  for (const name of ["utils/Deferred", "utils/ItemList", "Site", "SiteList", "Head", "Dashboard"]) {
    const file = path.join(__dirname, "..", "js", name + ".js");
    vm.runInContext(fs.readFileSync(file, "utf8"), context, {filename: file});
  }
  Page.on_settings = new context.Deferred();
  Page.on_server_info = new context.Deferred();
  const list = Page.site_list = new context.SiteList();
  const dashboard = Object.create(context.Dashboard.prototype);
  const head = Object.create(context.Head.prototype);
  const load = rows => {
    list.update();
    calls.at(-1).cb(rows);
  };
  function summary() {
    const view = dashboard.renderSyncStatus();
    if (!view) return null;
    assert.equal(view.props.role, "status");
    return Array.from(view.children).filter(Boolean).map(label => label.children);
  }
  return {Page, calls, list, head, dashboard, load, summary};
}

test("a reachable tracker and cached peers say nothing about checked Xites", () => {
  const {Page, dashboard, load, summary} = fixture();
  load([row("talk", "waiting"), row("post", "checking"), row("hub", "updating"),
    row("done", "checked"), row("other", "failed"), row("paused", "checked", {settings: {serving: false}})]);
  assert.equal(dashboard.healthState().label, "Online");
  assert.deepEqual(summary(), ["1/5 Xites checked", "1 checking", "1 updating", "1 waiting for peers", "1 failed"]);
  Page.server_info.offline = true;
  assert.equal(dashboard.healthState().label, "Offline mode");
  assert.equal(summary(), null);
});

test("an early update-all waits for the list, skips paused rows and ignores command acknowledgements", () => {
  const {calls, head, list, load, summary} = fixture();
  head.handleUpdateAllClick();
  assert.equal(calls.length, 0);
  load([row("talk", "waiting"), row("post", "checked"), row("paused", undefined, {settings: {serving: false}})]);
  const updates = calls.filter(call => call.cmd === "siteUpdate");
  assert.equal(updates.length, 2);
  assert.equal(new Set(updates.map(call => call.params.update_request_id)).size, 2);
  const talk = list.sites_byaddress.talk;
  const request = updates.find(call => call.params.address === "talk");
  request.cb("Updated");
  assert.deepEqual(summary(), ["0/2 Xites checked", "2 queued"]);
  const done = {event: ["updated", true], update_applied: true};
  list.onSiteInfo(row("talk", "checked", done));
  assert.equal(talk.syncBadge().text, "Queued");
  list.onSiteInfo(row("talk", "checking", {event: ["checking", true]}));
  assert.equal(talk.syncBadge().text, "Checking…");
  list.onSiteInfo(row("talk", "checked", {...done, update_applied: false, update_request_id: request.params.update_request_id}));
  assert.equal(talk.message, "Checked");
  updates.find(call => call.params.address === "post").cb({error: "cannot sync"});
  assert.deepEqual(summary(), ["1/2 Xites checked", "1 failed"]);
  assert.equal(list.sites_byaddress.post.syncBadge().text, "Update failed");
});

test("only a confirmed change may flash Updated, even after a retry or a drained queue", () => {
  const {calls, list, load} = fixture();
  load([row("talk", "checking", {tasks: 2})]);
  const site = list.sites[0];
  site.setRow(row("talk", "waiting"));
  assert.equal(site.syncBadge().text, "Waiting for peers");
  assert.notEqual(site.message_class, "done");
  site.handleUpdateClick();
  const first = calls.at(-1);
  site.handleCheckfilesClick();
  const retry = calls.at(-1);
  assert.equal(retry.params.check_files, true);
  const result = {event: ["updated", true], update_applied: true};
  first.cb({error: "late rejection"});
  site.setRow(row("talk", "checked", {...result, update_request_id: first.params.update_request_id}));
  assert.equal(site.syncStatus(), "queued");
  site.setRow(row("talk", "failed", {...result, update_request_id: retry.params.update_request_id, content_updated: false}));
  assert.equal(site.syncStatus(), "failed");
  assert.equal(site.message_class, "error");
  site.setRow(row("talk", "checked", result));
  assert.equal(site.message, "Updated!");
});

test("a collapsed merger reports a failed hub while only counting real rows", () => {
  const {list, load, summary} = fixture();
  load([row("post", "checked", {settings: {serving: true, permissions: ["Merger:Social"]}}),
    row("hub", "failed", {content: {title: "Hub", merged_type: "Social"}})]);
  assert.equal(list.sites_byaddress.post.syncBadge().text, "Update failed");
  assert.deepEqual(summary(), ["1/2 Xites checked", "1 failed"]);
});

test("an old in-flight snapshot cannot undo a push and old nodes still update without tokens", () => {
  const {calls, list, load, summary} = fixture();
  list.update();
  list.onSiteInfo(row("talk", "checked"));
  calls.at(-1).cb([row("talk", "waiting")]);
  assert.deepEqual(summary(), ["1/1 Xites checked"]);
  load([row("legacy")]);
  assert.equal(summary(), null);
  const site = list.sites[0];
  site.handleUpdateClick();
  assert.deepEqual({...calls.at(-1).params}, {address: "legacy"});
  site.setRow(row("legacy", undefined, {event: ["updated", true]}));
  assert.notEqual(site.message_class, "done");
  site.setRow(row("legacy", undefined, {event: ["updated", true], update_applied: true}));
  assert.equal(site.message, "Updated!");
});

test("reduced file progress keeps a row in the check and preserves its request", () => {
  const {calls, list, summary} = fixture();
  const progress = () => ({
    address: "talk", event: ["file_added", "data/users/a/content.json"],
    settings: {size: 0}, content: {}, tasks: 0
  });
  list.update();
  list.onSiteInfo(progress());
  calls.at(-1).cb([row("talk", "waiting")]);
  assert.deepEqual(summary(), ["0/1 Xites checked", "1 waiting for peers"]);
  const site = list.sites[0];
  site.requestUpdate();
  const id = calls.at(-1).params.update_request_id;
  list.onSiteInfo(row("talk", "checking", {event: ["checking", true], update_phase: "checking"}));
  list.onSiteInfo(progress());
  assert.equal(site.row.update_phase, "checking");
  assert.equal(site.update_request.id, id);
  assert.deepEqual(summary(), ["0/1 Xites checked", "1 checking"]);
  list.onSiteInfo(row("talk", "checked", {event: ["updated", true], update_applied: false, update_request_id: id}));
  assert.equal(site.message, "Checked");
});

test("only terminal recovery retires a dropped result, without a success flash", () => {
  const {list, load} = fixture();
  load([row("talk", "waiting")]);
  const site = list.sites[0];
  for (const terminal of ["checked", "failed"]) {
    site.requestUpdate();
    const recovery = {event: ["updated", true], update_recovered: true, update_applied: false};
    for (const status of ["waiting", "checking", "updating"]) {
      list.onSiteInfo(row("talk", status, recovery));
      assert.ok(site.update_request);
    }
    list.onSiteInfo(row("talk", terminal, recovery));
    assert.equal(site.update_request, null);
    assert.equal(site.syncStatus(), terminal);
    assert.notEqual(site.message_class, "done");
  }
});
