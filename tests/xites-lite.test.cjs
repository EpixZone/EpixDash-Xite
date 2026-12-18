const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

// "Xites lite" (serverInfo.xites_lite) leaves community xites out of the
// Discover tiles. The app-store builds of the mobile apps turn it on; desktop
// and direct-download builds leave it off.
const COMMUNITY = ["Epix Talk", "Epix Blog", "Epix Post", "Epix Mail", "Epix Sites", "Epix Wiki"];
const ALWAYS = ["Epix Documentation", "xID", "Explorer", "VRF Debugger"];

function welcomeTitles(serverInfo) {
  const context = {
    _: text => text,
    LogMixin: { log() {} },
    document: { location: { host: "127.0.0.1:42222" } },
    location: { pathname: "/dashboard.epix/" },
  };
  context.window = context;
  vm.createContext(context);
  for (const file of ["js/lib/maquette.js", "js/utils/Time.js", "js/utils/Text.js", "js/FeedList.js"]) {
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
    for (const title of COMMUNITY.concat(ALWAYS)) assert.ok(titles.includes(title), title);
  }
});

test("xites lite shows only the non-community tiles", () => {
  const titles = welcomeTitles({ xites_lite: true });
  for (const title of COMMUNITY) assert.ok(!titles.includes(title), title);
  for (const title of ALWAYS) assert.ok(titles.includes(title), title);
});

test("community tiles stay out until serverInfo arrives", () => {
  const titles = welcomeTitles(null);
  for (const title of COMMUNITY) assert.ok(!titles.includes(title), title);
  for (const title of ALWAYS) assert.ok(titles.includes(title), title);
});
