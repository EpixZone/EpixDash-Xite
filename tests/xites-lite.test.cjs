const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

// "Xites lite" (serverInfo.xites_lite) shows no xite tiles on the welcome
// page. The app-store builds of the mobile apps turn it on; desktop and
// direct-download builds leave it off.
const TILES = ["Epix Talk", "Epix Blog", "Epix Post", "Epix Mail", "Epix Sites", "Epix Wiki",
  "Epix Documentation", "xID", "Explorer", "VRF Debugger"];

function welcomeTitles(serverInfo) {
  const context = {
    _: text => text,
    LogMixin: { log() {} },
    document: { location: { host: "127.0.0.1:42222" } },
    location: { pathname: "/dashboard.epix/" },
  };
  context.window = context;
  vm.createContext(context);
  for (const file of ["js/lib/maquette.js", "js/utils/Time.js", "js/utils/Text.js", "js/Site.js", "js/FeedList.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, { filename: file });
  }
  context.h = context.maquette.h;
  context.Page = { server_info: serverInfo, site_info: { peers: 1 }, site_list: { sites_byaddress: {} } };
  const list = Object.create(context.FeedList.prototype);
  const titles = [];
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (node.vnodeSelector === "div.title") titles.push(node.text || (node.children || []).map(c => c.text).join(""));
    (node.children || []).forEach(walk);
  })(list.renderWelcome());
  return titles;
}

test("desktop and direct-download builds show every tile", () => {
  for (const info of [{}, { xites_lite: false }]) {
    const titles = welcomeTitles(info);
    for (const title of TILES) assert.ok(titles.includes(title), title);
  }
});

test("xites lite shows no tiles", () => {
  assert.deepEqual(welcomeTitles({ xites_lite: true }), []);
});

test("no tiles until serverInfo arrives", () => {
  assert.deepEqual(welcomeTitles(null), []);
});
