const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function dashboard() {
  const commands = [];
  let timer;
  const Page = {
    site_list: {sites: []},
    projector: {scheduleRender() {}},
    cmd(name, params, reply) {
      if (name !== "optionalLimitStats") commands.push({name, params: structuredClone(params), reply});
    }
  };
  const context = vm.createContext({
    Page, _: text => text, LogMixin: {}, Text: {formatSize: String},
    document: {addEventListener() {}, body: {addEventListener() {}, removeEventListener() {}}},
    setTimeout(fn) { timer = fn; }, clearTimeout() { timer = null; }
  });
  context.window = context;
  for (const name of ["lib/maquette", "SiteFiles", "Bigfiles", "FilesResult", "PageFiles"]) {
    const file = path.join(__dirname, "..", "js", name + ".js");
    vm.runInContext(fs.readFileSync(file, "utf8"), context, {filename: file});
  }
  context.h = context.maquette.h;
  const page = Page.page_files = new context.PageFiles();
  function site(address, ...names) {
    const source = {row: {address}};
    source.files = new context.SiteFiles(source);
    source.files.items = names.map(inner_path => ({inner_path, size: 100}));
    Page.site_list.sites.push(source);
    return source;
  }
  function select(files, address, name) {
    const selection_key = {value: context.SiteFiles.key(address, name)};
    files.handleSelectClick({currentTarget: {attributes: {selection_key}}, detail: 0, stopPropagation() {}});
  }
  function flush() {
    const pending = timer;
    timer = null;
    pending?.();
  }
  return {page, commands, site, select, flush};
}

const shared = {sharing: true, serving: true, mixed: false};
const withheld = {...shared, sharing: false};

test("one read per selected group, confirmation, dismissal and restoring sharing", () => {
  const {page, site, commands, select, flush} = dashboard();
  const {files} = site("talk", "b.jpg", "a.mp3");
  page.renderSelectbar();
  flush();
  assert.deepEqual(commands, []);
  select(files, "talk", "b.jpg");
  select(files, "talk", "a.mp3");
  flush();
  const paths = {address: "talk", inner_paths: ["a.mp3", "b.jpg"]};
  assert.equal(commands.length, 1);
  assert.equal(commands[0].name, "fileSharing");
  assert.deepEqual(commands[0].params, paths);
  commands[0].reply(shared);
  assert.equal(page.sharingStatus(), "Sharing on");
  const stop = page.renderSharing().find(node => node?.text === "Don’t share");
  stop.properties.onclick();
  stop.properties.onclick();
  assert.equal(commands.length, 2);
  assert.equal(commands[1].name, "fileSetSharing");
  assert.deepEqual(commands[1].params, {...paths, sharing: false});
  commands[1].reply({...shared, declined: true});
  assert.equal(page.sharingStatus(), "Sharing on");
  stop.properties.onclick();
  commands[2].reply(withheld);
  assert.equal(page.sharingStatus(), "Sharing off");
  page.renderSharing().find(node => node?.text === "Share").properties.onclick();
  assert.deepEqual(commands[3].params, {...paths, sharing: true});
  commands[3].reply({...shared, serving: false});
  assert.equal(page.sharingStatus(), "Sharing paused");
  assert.equal(page.selected_files_num, 2);
});

test("search scopes identical paths to one source and ignores stale replies", () => {
  const {page, commands, select, flush} = dashboard();
  const files = page.result.files;
  page.result.filter_inner_path = "cover";
  files.items = ["talk", "post"].map(address => ({address, inner_path: "cover.png", size: 100}));
  select(files, "talk", "cover.png");
  flush();
  assert.deepEqual(commands[0].params, {address: "talk", inner_paths: ["cover.png"]});
  select(files, "post", "cover.png");
  flush();
  assert.equal(commands.length, 1);
  assert.equal(page.renderSharing(), undefined);
  select(files, "talk", "cover.png");
  flush();
  assert.equal(commands[1].params.address, "post");
  commands[1].reply(withheld);
  commands[0].reply(shared);
  assert.equal(page.sharingStatus(), "Sharing off");
  page.shareFiles();
  page.handleSelectbarCancel();
  commands[2].reply(shared);
  assert.equal(page.selected_files_num, 0);
  assert.equal(page.renderSharing(), undefined);
});

test("mixed selection offers both choices and a failed write reloads the node setting", () => {
  const {page, site, commands, select, flush} = dashboard();
  const {files} = site("a", "1", "2");
  select(files, "a", "1");
  select(files, "a", "2");
  flush();
  commands[0].reply({...withheld, mixed: true});
  assert.equal(page.sharingStatus(), "Partly shared");
  assert.deepEqual(Array.from(page.renderSharing(), node => node.text), ["Share", "Don’t share"]);
  page.stopSharing();
  commands[1].reply({error: "unavailable"});
  assert.equal(commands[2].name, "wrapperNotification");
  flush();
  assert.equal(commands[3].name, "fileSharing");
  commands[3].reply({error: "unknown command"});
  assert.equal(page.renderSharing(), undefined);
  page.handleSelectbarPin();
  assert.equal(commands[4].name, "optionalFilePin");
  assert.deepEqual(commands[4].params, [["1", "2"], "a"]);
});

test("large selections are bounded and a refresh cannot change the requested paths", () => {
  const {page, site, commands, flush} = dashboard();
  const {files} = site("a", ...Array.from({length: 257}, (_, i) => String(i)));
  for (const item of files.items) files.selected["a|" + item.inner_path] = true;
  page.checkSelectedFiles();
  flush();
  assert.equal(commands.length, 0);
  files.items.pop();
  page.checkSelectedFiles();
  flush();
  assert.equal(commands[0].params.inner_paths.length, 256);
  commands[0].reply(shared);
  files.items.pop();
  page.stopSharing();
  assert.equal(commands.length, 1);
  assert.equal(page.renderSharing(), undefined);
});
