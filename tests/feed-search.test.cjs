const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

// What someone types in the feed search box is text, not a regular
// expression: "fix(" or "a[b" used to make Text.highlight throw, and
// renderFeed then drew every feed item as an empty div. Feed titles are
// written by other people, so the highlight has to stay text as well: the
// only element it adds is the Dashboard's own span.
function dashboard() {
  const context = {
    _: text => text,
    // renderFeed logs what it catches, then draws an empty div.
    LogMixin: { log() {} },
    document: { location: { host: "127.0.0.1:42222" } },
    location: { pathname: "/dashboard.epix/" },
  };
  context.window = context;
  vm.createContext(context);
  for (const file of ["js/lib/maquette.js", "js/lib/marked.min.js", "js/utils/Time.js", "js/utils/Text.js", "js/FeedList.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, {
      filename: file
    });
  }
  context.h = context.maquette.h;
  return context;
}

function searching(list, text) {
  list.searching = text;
  list.searching_text = text;
  return list;
}

// Plain text: a string, or the text vnode maquette makes of one.
function isText(part) {
  return typeof part === "string" || part.vnodeSelector === "";
}

// The text the page shows: maquette writes strings and vnode text as text
// nodes, never as html.
function shown(parts) {
  return [].concat(parts).map(part => typeof part === "string" ? part : part.text).join("");
}

// The highlighted pieces, checking that each one is a plain highlight span
// holding text only.
function highlights(parts) {
  return [].concat(parts).filter(part => !isText(part)).map(part => {
    assert.equal(part.vnodeSelector, "span.highlight");
    assert.deepEqual(Object.keys(part.properties), ["key"]);
    assert.equal(part.children, undefined);
    return part.text;
  });
}

test("search text is matched literally and case-insensitively", () => {
  const list = Object.create(dashboard().FeedList.prototype);
  const title = "Bug fix (urgent) a[b] FIX(2) .* \\d";
  for (const [search, expected] of [
    ["fix(", ["FIX("]],
    ["a[b", ["a[b"]],
    ["(urgent)", ["(urgent)"]],
    [".*", [".*"]],
    ["\\d", ["\\d"]],
    ["fix", ["fix", "FIX"]],
    ["nothing here", []],
  ]) {
    const parts = searching(list, search).formatTitle(title);
    assert.equal(shown(parts), title, search);
    assert.deepEqual(highlights(parts), expected, search);
  }
});

test("a highlighted title from someone else stays text", () => {
  const list = Object.create(dashboard().FeedList.prototype);
  const title = "<b onmouseover=\"alert(1)\">fix(</b> <img src=x onerror=alert(1)>";
  for (const [search, expected] of [["fix(", ["fix("]], ["\">fix(", ["\">fix("]], ["onerror=", ["onerror="]]]) {
    const parts = searching(list, search).formatTitle(title);
    assert.equal(shown(parts), title, search);
    assert.deepEqual(highlights(parts), expected, search);
  }
});

// What the page shows for excerpt html: the tags dropped and the character
// references these tests use decoded, the way a browser does.
function shownText(html) {
  const named = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", eacute: "\u00e9" };
  return html.replace(/<[^>]*>/g, "").replace(/&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (all, ref) => {
    if (ref[0] === "#") {
      return String.fromCodePoint(/^#x/i.test(ref) ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10));
    }
    return Object.hasOwn(named, ref) ? named[ref] : all;
  });
}

function excerpt(list, body, search) {
  return searching(list, search).renderExcerpt(body, 220).html;
}

test("a body search matches the text the page shows and never cuts a character reference", () => {
  const list = Object.create(dashboard().FeedList.prototype);
  // Each of these used to highlight part of a reference: "Tom &amp; Jerry"
  // came out as "Tom &<span>amp</span>; Jerry" and showed as "Tom &amp; Jerry".
  for (const [body, search] of [
    ["Tom & Jerry", "amp"], ["a < b", "lt;"], ["say \"hi\"", "quot"], ["it's", "#39"], ["a > b", "gt"],
    ["Tom & Jerry", "p; J"], ["Tom &amp; Jerry", "amp"], ["caf&eacute;", "eacute"], ["&#169; 2026", "169"],
  ]) {
    assert.equal(excerpt(list, body, search), excerpt(list, body, null), body + " / " + search);
  }
  // What the page shows is found, a reference counting as its character.
  assert.equal(excerpt(list, "Tom & Jerry", "& j"), "Tom <span class=\"highlight\">&amp; J</span>erry");
  assert.equal(excerpt(list, "Tom &amp; Jerry", "& j"), "Tom <span class=\"highlight\">&amp; J</span>erry");
  assert.equal(excerpt(list, "x <b> y", "<b>"), "x <span class=\"highlight\">&lt;b&gt;</span> y");
  assert.equal(excerpt(list, "&#169; 2026", "\u00a9 20"), "<span class=\"highlight\">&#169; 20</span>26");
  assert.equal(excerpt(list, "caf&eacute; Caf\u00e9", "caf"), "<span class=\"highlight\">caf</span>&eacute; <span class=\"highlight\">Caf</span>\u00e9");
  // Tags are never searched.
  assert.equal(excerpt(list, "[x](https://e.example/strong) **b**", "strong"), "<a href=\"https://e.example/strong\">x</a> <strong>b</strong>");
});

test("a body highlight adds its span and changes nothing else", () => {
  const list = Object.create(dashboard().FeedList.prototype);
  const pieces = [
    "Tom", " ", "&", "&amp;", "&lt;", "&gt;", "&quot;", "&#39;", "&apos;", "&#169;", "&#xA9;", "&#128512;",
    "&eacute;", "&zz;", "&am", "p;", "<", ">", "\"", "'", "amp", "lt;", "#39", "x", "**", "*", "`", "_", "\\",
    "[a](https://e.example/?q=1&amp;r=2)", "<https://e.example/&amp;>", "caf\u00e9", "\ud83d\ude00",
  ];
  let seed = 1;
  const pick = n => (seed = seed * 48271 % 2147483647) % n;
  let highlights = 0;
  for (let i = 0; i < 3000; i++) {
    let body = "";
    for (let k = 1 + pick(10); k > 0; k--) {
      body += pieces[pick(pieces.length)];
    }
    const plain = excerpt(list, body, null);
    // Search for a piece of the text as typed or as shown.
    const source = pick(2) ? body : shownText(plain);
    const start = pick(source.length);
    const search = source.slice(start, start + 2 + pick(4));
    const html = excerpt(list, body, search);
    const where = JSON.stringify(body) + " / " + JSON.stringify(search);
    // Without its spans the html is what it was, so the page shows the same text.
    assert.equal(html.split("<span class=\"highlight\">").join("").split("</span>").join(""), plain, where);
    // No span lands inside a reference: every & still starts a whole one.
    for (const text of html.split(/<[^>]*>/)) {
      assert.doesNotMatch(text, /&(?!(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);)/, where);
    }
    // Each highlight shows what was searched for.
    for (const match of html.matchAll(/<span class="highlight">([^<]*)<\/span>/g)) {
      assert.ok(shownText(match[1]).toLowerCase().includes(search.toLowerCase()), where);
      highlights++;
    }
  }
  assert.ok(highlights > 500, highlights + " highlights");
});

test("searching for text with ( or [ still renders every feed item", () => {
  const context = dashboard();
  const site = {
    row: { address: "epix1example", content: { title: "Git Epix" } },
    faviconKey: () => "1",
    getHref: () => "/epix1example/",
  };
  context.Page = { site_list: { item_list: { items_bykey: { epix1example: site } } } };
  const list = Object.create(context.FeedList.prototype);
  Object.assign(list, { filter: null, date_feed_visit: null, favicon_failed: {}, favicon_retries: {} });
  for (const search of ["fix(", "a[b"]) {
    const item = searching(list, search).renderFeed({
      key: "1", site: "epix1example", type: "issue", date_added: 1, url: "repo/?x",
      title: "Crash in fix(es) for a[b]", body: "Seen after **fix(** and a[b] [link](https://example.com/p)",
    });
    assert.equal(item.vnodeSelector, "div.feed.issue", search);
    const title = item.children.find(child => child.vnodeSelector === "div.title-container")
      .children.find(child => child.vnodeSelector === "a.title");
    assert.equal(shown(title.children), "Crash in fix(es) for a[b]", search);
    assert.deepEqual(highlights(title.children), [search], search);
    const body = item.children.find(child => child.vnodeSelector === "div.body");
    assert.match(body.properties.innerHTML, /<span class="highlight">/, search);
  }
});
