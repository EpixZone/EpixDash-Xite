const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function fixture() {
  const info = {network_status: {reachable: true}};
  const Page = {params: {}, server_info: info, announcer_stats: {seed: {status: "announced"}}};
  const navigator = {userAgent: "Firefox", maxTouchPoints: 0};
  const ctx = vm.createContext({
    navigator, Text: {getSiteUrl: address => "/" + address + "/"},
    Page, _: text => text, LogMixin: {}, setInterval() {},
    document: {body: {className: ""}}, MutationObserver: class {observe() {}},
    ChartTimeline: class {}, ChartBig: class {data_total = {}},
    ChartWorld: class {}, XiteRank: class {}, StatList: class {},
    h(tag, props, children) { return {tag, props, children: children ?? props}; }
  });
  ctx.window = ctx;
  for (const name of ["Dashboard", "Chart", "NetworkStats"]) {
    const file = path.join(__dirname, "..", "js", name + ".js");
    vm.runInContext(fs.readFileSync(file, "utf8"), ctx, {filename: file});
  }
  const dash = Page.dashboard = Object.create(ctx.Dashboard.prototype);
  const stats = new ctx.NetworkStats();
  const tile = () => {
    const [label, number, sub] = stats.renderKpis().children.find(node => node.props.key === "peers").children;
    return [label.children[1], number.children, sub.children];
  };
  return {Page, info, dash, navigator, tile, chart: stats.chart_connections};
}

test("private mode uses the Epix Browser switch independently of peer health", () => {
  const {info, dash, navigator} = fixture();
  info.network_status.private_mode = true;
  info.connected_peers = 5;
  const warns = () => dash.getWarnings().some(w => w.title === "Check your browser's routing");
  assert.equal(dash.healthState().label, "Healthy");
  assert.equal(warns(), true, "a regular browser has no routing guarantee");
  info.browser_tor_clearnet = true;
  assert.equal(warns(), true, "a saved preference cannot identify a managed browser");
  info.epix_browser = true;
  assert.equal(warns(), false);
  info.browser_tor_clearnet = false;
  assert.equal(warns(), true);
  info.network_status.private_mode = false;
  assert.equal(warns(), true, "disabling node Tor also turns off private mode");
  assert.match(dash.getWarnings()[0].descr, /public requests need Tor/);
  info.browser_tor_clearnet = true;
  assert.equal(warns(), false, "a managed browser route is independent of peer mode");
  info.network_status.private_mode = true;
  info.browser_tor_clearnet = false;
  delete navigator.maxTouchPoints;
  assert.equal(warns(), true, "a Firefox heuristic cannot override an explicit opt-out");
  delete info.browser_tor_clearnet;
  assert.equal(warns(), true);
  info.browser_tor_clearnet = true;
  assert.equal(warns(), false);
  info.epix_browser = false;
  assert.equal(warns(), false, "preserve the legacy Tor Browser exception");
  info.network_status.private_mode = false;
  navigator.userAgent = "Chromium";
  assert.equal(warns(), false);
});

test("only a browser routing warning does not suggest a node restart", () => {
  const {info, dash} = fixture();
  dash.icon = () => null;
  info.epix_browser = true;
  info.browser_tor_clearnet = false;
  const restart = () => dash.renderWarningsSection()[1].children.some(node => node?.tag === "button.wrestart");
  assert.equal(restart(), false);
  info.timecorrection = 31;
  assert.equal(restart(), true);
});

test("Connections lists only networks regardless of peer count", () => {
  const {info, dash} = fixture();
  for (const count of [undefined, 0, 12]) {
    info.connected_peers = count;
    const rows = dash.renderConnections().children;
    assert.deepEqual(Array.from(rows, row => row.props.key), ["clearnet", "tor", "i2p"]);
  }
});

test("distinct live peers override socket counts and stale chart data, even at zero", () => {
  const {info, dash, tile, chart} = fixture();
  info.connections = 17;
  info.connected_peers = 0;
  assert.equal(dash.healthState().label, "Waiting for peers");
  assert.deepEqual(tile(), ["Peers connected", "0", "Live"]);
  chart.type_data = {connection: 0, peer: 200};
  info.connected_peers = 4;
  assert.equal(dash.healthState().label, "Healthy");
  assert.deepEqual(tile(), ["Peers connected", "4", "Live"]);
  assert.equal(chart.formatValue(chart.type_data), "0 at last sample");
  assert.equal(chart.formatFacts(chart.type_data).find(f => f.label === "Known peers").value, "200");
  chart.type_data.connection = 13;
  info.connected_peers = 0;
  assert.deepEqual(tile(), ["Peers connected", "0", "Live"]);
});

test("old nodes and incomplete samples never imply zero authenticated peers", () => {
  const {info, dash, tile, chart} = fixture();
  info.connections = 9;
  chart.type_data = {peer: 22};
  for (const value of [undefined, null, -1, 1.5, "3"]) {
    info.connected_peers = value;
    assert.equal(dash.connectedPeers(), null);
    assert.equal(tile()[1], "–");
  }
  assert.equal(chart.formatValue(chart.type_data), null);
  assert.equal(dash.healthState().label, "Healthy");
  chart.type_data.connection = 3;
  assert.deepEqual(tile(), ["Connections", "3", "Last sample"]);
});

test("tracker failures during peer discovery do not turn the header red", () => {
  const {Page, info, dash} = fixture();
  Page.announcer_stats = {first: {status: "error"}, second: {status: "error"}};
  info.connected_peers = 0;
  assert.equal(dash.healthState().label, "Waiting for peers");
  assert.equal(dash.healthState().cause, "0 of 2 trackers answering");
  info.connected_peers = 1;
  assert.equal(dash.healthState().label, "Healthy");
  assert.equal(dash.healthState().cause, "0 of 2 trackers answering");
  delete info.connected_peers;
  assert.equal(dash.healthState().label, "Bad", "older nodes rely on tracker verdicts");
});

test("ready routers without an authenticated peer still leave the node connecting", () => {
  const {info, dash, chart} = fixture();
  info.connected_peers = 0;
  // A cached consensus can let Tor finish startup before a relay answers.
  const tor = {enabled:true, status:"Always", reachable:false};
  const i2p = {enabled:true, phase:"Ready", reachable:false};
  info.network_status = {private_mode:true, reachable:false, tor, i2p};
  for (const peers of [0, 1, 0]) {
    info.connected_peers = peers;
    assert.equal(dash.healthState().label, peers ? "Healthy" : "Waiting for peers");
    assert.equal(dash.torStat(tor).children[1], "Ready");
    assert.equal(dash.i2pRow(i2p).children[1].children[1], "Ready");
    const facts = chart.formatFacts({});
    for (const key of ["tor", "i2p"]) {
      assert.equal(facts.find(f => f.key === key).value, "Ready");
    }
  }
});

test("a failed router offers details without hiding healthy peers on another route", () => {
  const {info, dash} = fixture();
  info.connected_peers = 3;
  const tor = {enabled: true, status: "Always"};
  const i2p = {enabled: true, reachable: false, phase: "Starting…"};
  info.network_status = {reachable: false, tor, i2p};
  const row = () => dash.renderConnections().children.at(-1);
  assert.equal(row().children[1].children[0].props.key, "loader");
  i2p.phase = "Failed: protocol: i2p reseed failed: failed to reseed";
  const failure = row();
  assert.equal(failure.tag, "details.conerror");
  const [summary, reason] = failure.children;
  const [icon, label] = summary.children[1].children;
  assert.equal(icon.props.key, "warn");
  assert.equal(label, "Couldn’t start");
  assert.equal(reason.children, i2p.phase);
  assert.equal(dash.healthState().label, "Healthy");
  assert.deepEqual([...dash.networkNames()], ["Tor"]);
  i2p.enabled = false;
  assert.equal(row().children[1].children[1], "Off");
  Object.assign(i2p, {enabled: true, reachable: true, phase: "Ready"});
  assert.equal(row().children[1].children[1], "Ready");
  assert.deepEqual([...dash.networkNames()], ["Tor", "I2P"]);
  tor.status = "Failed";
  assert.equal(dash.torStat(tor).children[0].props.key, "warn");
  assert.equal(dash.healthState().label, "Healthy");
});

test("I2P can connect on its own while Tor starts or retries", () => {
  const {info, dash, chart} = fixture();
  const tor = {enabled:true, status:"Bootstrapping", reachable:false};
  const i2p = {enabled:true, phase:"Starting…", reachable:false};
  info.network_status = {private_mode:true, reachable:false, tor, i2p};
  const i2pFact = () => chart.formatFacts({}).find(f => f.key === "i2p").value;
  info.connected_peers = 0;
  assert.equal(dash.privateMode(), true);
  assert.equal(dash.healthState().label, "Starting…");
  tor.status = "Failed";
  assert.equal(dash.healthState().label, "Starting…");
  i2p.phase = "Failed: no routers";
  assert.equal(dash.healthState().label, "Failed");
  assert.equal(i2pFact(), "Couldn’t start");
  i2p.phase = "Ready";
  assert.equal(i2pFact(), "Ready");
  assert.equal(dash.healthState().label, "Waiting for peers");
  info.connected_peers = 1;
  for (const status of ["Bootstrapping", "Failed", "Disabled"]) {
    tor.status = status;
    tor.enabled = status !== "Disabled";
    assert.equal(dash.healthState().label, "Healthy");
    assert.deepEqual([...dash.networkNames()], ["I2P"]);
    assert.equal(dash.canChangeRouting(), true);
  }
  i2p.enabled = false;
  assert.deepEqual([...dash.networkNames()], []);
});

test("the live privacy policy overrides Tor status and listener address", () => {
  const {info, dash} = fixture();
  info.fileserver_ip = "127.0.0.1";
  assert.equal(dash.canChangeRouting(), false);
  info.network_status.tor = {enabled: true, status: "OK"};
  assert.equal(dash.privateMode(), false);
  info.network_status.private_mode = true;
  assert.equal(dash.privateMode(), true);
  info.network_status.tor.status = "Always";
  info.network_status.private_mode = false;
  assert.equal(dash.privateMode(), false);
  assert.equal(dash.torStat(info.network_status.tor).children[1], "Ready");
});

test("leaving private mode needs explicit consent before saving a direct route", () => {
  const {Page, info, dash} = fixture();
  info.network_status.tor = {enabled: true, status: "Always"};
  const calls = [];
  Page.cmd = (cmd, params, done) => calls.push({cmd, params, done});
  for (const dismissed of [false, 0, null, undefined, "1", {error: "failed"}]) {
    dash.handlePrivateToggleClick();
    const prompt = calls.shift();
    assert.equal(prompt.cmd, "wrapperConfirm");
    assert.match(prompt.params[0], /IP address.*clearnet peers and trackers/);
    prompt.done(dismissed);
    assert.equal(calls.length, 0);
  }
  dash.handlePrivateToggleClick();
  calls.shift().done(1);
  const save = calls.shift();
  assert.equal(save.cmd, "configSet");
  assert.deepEqual([...save.params], ["tor", "enable"]);
  save.done("ok");
  const restart = calls.shift();
  assert.equal(restart.cmd, "wrapperConfirm");
  restart.done(false);
  assert.equal(calls.length, 0);
  info.network_status.tor.status = "OK";
  dash.handlePrivateToggleClick();
  const restore = calls.shift();
  assert.equal(restore.cmd, "configSet");
  assert.deepEqual([...restore.params], ["tor", "always"]);
  restore.done({error: "failed"});
  assert.equal(calls.shift().params[0], "error");
  assert.equal(calls.length, 0);
});

test("routing controls stay inactive if the connection or permissions change", () => {
  const {Page, info, dash} = fixture();
  info.network_status.tor = {enabled: true, status: "Bootstrapping"};
  const calls = [];
  Page.cmd = (cmd, params, done) => calls.push({cmd, done});
  dash.handlePrivateToggleClick();
  assert.equal(calls.length, 0);
  info.network_status.tor.status = "Always";
  dash.handlePrivateToggleClick();
  info.network_status.private_mode = false;
  calls.shift().done(1);
  assert.equal(calls.length, 0);
  info.network_status.private_mode = true;
  dash.handlePrivateToggleClick();
  Page.disconnected = true;
  calls.shift().done(1);
  Page.disconnected = false;
  info.ui_restrict = true;
  dash.handlePrivateToggleClick();
  info.ui_restrict = false;
  info.offline = true;
  dash.handlePrivateToggleClick();
  assert.equal(calls.length, 0);
});

test("Tor can carry live peers before the inbound onion is published", () => {
  const {Page, info, dash, chart, tile} = fixture();
  const tor = {enabled: true, reachable: false, status: "Bootstrapping"};
  info.network_status = {reachable: false, tor};
  info.connected_peers = 0;
  assert.equal(dash.healthState().label, "Starting…");
  tor.status = "Failed";
  assert.equal(dash.healthState().label, "Tor failed");
  for (const status of ["Always", "OK"]) {
    tor.status = status;
    info.connected_peers = 3;
    assert.equal(dash.healthState().label, "Healthy");
    assert.equal(chart.formatFacts({}).find(f => f.key === "tor").value, "Ready");
    assert.equal(dash.torStat(tor).tag, "span.constat.ok-ink");
    info.connected_peers = 0;
    assert.equal(dash.healthState().label, "Waiting for peers");
  }
  Page.announcer_stats = {};
  assert.equal(dash.healthState().label, "Waiting for peers");
  info.connected_peers = 2;
  assert.equal(dash.healthState().cause, "Waiting for trackers…");
  Page.announcer_stats = {seed: {status: "error"}};
  assert.equal(dash.healthState().label, "Healthy");
  assert.equal(dash.healthState().cause, "0 of 1 trackers answering");
  chart.type_data = {connection: 7};
  info.offline = true;
  assert.equal(dash.healthState().label, "Offline mode");
  assert.equal(dash.connectedPeers(), null);
  assert.equal(tile()[1], "–");
  assert.equal(chart.formatFacts(chart.type_data).length, 0);
  info.offline = false;
  Page.disconnected = true;
  assert.equal(dash.healthState().label, "Reconnecting…");
  assert.equal(dash.connectedPeers(), null);
  assert.equal(tile()[1], "–");
  assert.equal(chart.formatFacts(chart.type_data).length, 0);
});
