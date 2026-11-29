const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

// Feed excerpts and mute or block reasons are written by other people and go
// to innerHTML on a page with ADMIN rights. Only markup the Dashboard builds
// itself may come out: never a tag, an attribute or a script link from the
// text.
function dashboard() {
  const context = {
    _: text => text,
    LogMixin: {},
    document: { location: { host: "127.0.0.1:42222" } },
    location: { pathname: "/dashboard.epix/" },
  };
  context.window = context;
  vm.createContext(context);
  for (const file of ["js/lib/marked.min.js", "js/utils/Text.js", "js/FeedList.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context, {
      filename: file
    });
  }
  return context;
}

function feedList(context) {
  const list = Object.create(context.FeedList.prototype);
  list.searching_text = null;
  return list;
}

// An attribute value the way a browser reads it: character references
// decoded in one pass, tabs and newlines dropped, the ends trimmed.
function attributeUrl(value) {
  const named = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", colon: ":", tab: "\t", newline: "\n" };
  return value
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);?/gi, (all, ref) => {
      if (ref[0] === "#") {
        return String.fromCodePoint(ref[1].toLowerCase() === "x" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10));
      }
      return named[ref.toLowerCase()] || all;
    })
    .replace(/[\t\n\r]/g, "")
    .replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "");
}

function assertSafe(html) {
  // Every & starts a whole character reference, so nothing the browser
  // decodes can run on into the text after it.
  assert.doesNotMatch(html, /&(?!(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);)/, html);
  for (const tag of html.match(/<[^>]*>/g) || []) {
    assert.match(tag, /^<\/?(strong|em|code|br|a|div|b|span)( (class|href)="[^"<>]*")*>$/, tag);
    const href = /href="([^"]*)"/.exec(tag);
    if (href) {
      const scheme = /^([a-z][a-z0-9+.\-]*):/i.exec(attributeUrl(href[1]));
      assert.ok(!scheme || /^(https?|epix)$/i.test(scheme[1]), tag);
    }
  }
}

const hostile = [
  "<b style=\"animation:rotate 1s\" onanimationstart=\"Page.cmd('siteList')\">spin</b>",
  "<b style=\"position:fixed;inset:0;display:block\" onmouseover=\"alert(1)\">.</b>",
  "<a href=\"javascript:alert(1)\" target=\"_self\">raw js link</a>",
  "<a href=\" &#106;avascript:alert(1)\">entity link</a>",
  "<code onclick=\"alert(1)\">code</code> <i onmouseover=\"alert(1)\">i</i> <s onclick=\"alert(1)\">s</s>",
  "<img src=x onerror=alert(1)> <svg onload=alert(1)></svg> <script>alert(1)</script>",
  "[md js](javascript:alert(1)) [md tab](java\tscript:alert(1)) [md data](data:text/html,hi)",
  "[entity](javascript&#58this;alert(1&#41;) [colon](javascript&colon;alert(1)) [vb](vbscript:msgbox)",
  "[q](https://example.com/\"onmouseover=\"alert(1)) [t](https://example.com/ \"x\\\" onmouseover=\\\"alert(1)\")",
  "<javascript:alert(1)> [**x**](javascript:alert(1)) ![x\" onerror=\"alert(1)](y)",
  "> [qa-bob](#) <b onmouseover=\"alert(1)\">quoted</b>\n\nanswer <i onmouseover=\"alert(1)\">x</i>",
  "@qa-eve: <b onmouseover=\"alert(1)\">after the author prefix</b>",
  "&lt;b onmouseover=&quot;alert(1)&quot;&gt;ref&lt;/b&gt; &#60;img src=x onerror=alert(1)&#62; &#x3C;svg onload=alert(1)&#x3E;",
  "[ref](javascript&#58;alert(1)) [ref](&#106;avascript:alert(1)) [ref](java&#x73;cript:alert(1)) <java&#115;cript:alert(1)>",
  "&#91;x&#93;&#40;javascript:alert(1)&#41; [&quot; onmouseover=&quot;alert(1)](https://e.example/) &amp;lt;b&amp;gt;",
];

test("hostile feed bodies render as text, never as markup", () => {
  const list = feedList(dashboard());
  for (const body of hostile) {
    for (const [type, opts] of [["issue", {}], ["comment", { author: "qa-eve" }], ["comment", { more: true }]]) {
      const html = list.formatBodyHtml(body, type, Object.assign({ href: "/epix1example/repo/" }, opts));
      assertSafe(html);
      assert.doesNotMatch(html, /<[^>]*\son[a-z]+=/i, html);
    }
  }
  assert.match(list.inlineMarkdown("<b onmouseover=\"alert(1)\">x</b>"), /^&lt;b onmouseover=&quot;alert\(1\)&quot;&gt;x&lt;\/b&gt;$/);
});

test("bold, italic, code and safe links still render in the feed", () => {
  const list = feedList(dashboard());
  assert.equal(
    list.inlineMarkdown("**b** *i* _u_ `a < b` [l](https://e.example/p) [r](repo/?x) <https://e.example/a> [e](epix://talk.epix/t/1)"),
    "<strong>b</strong> <em>i</em> <em>u</em> <code>a &lt; b</code> <a href=\"https://e.example/p\">l</a> <a href=\"repo/?x\">r</a> " +
    "<a href=\"https://e.example/a\">https://e.example/a</a> <a href=\"epix://talk.epix/t/1\">e</a>"
  );
  assert.equal(list.inlineMarkdown("[wiki](https://en.wikipedia.org/wiki/Foo_(bar))"), "<a href=\"https://en.wikipedia.org/wiki/Foo_(bar)\">wiki</a>");
});

test("a link to any other scheme keeps its text but loses the link", () => {
  const list = feedList(dashboard());
  assert.equal(list.inlineMarkdown("[x](javascript:alert(1))"), "x");
  assert.equal(list.inlineMarkdown("[d](data:text/html,hi) [m](mailto:a@b.example)"), "d m");
  assert.equal(list.inlineMarkdown("<javascript:alert(1)>"), "&lt;javascript:alert(1)&gt;");
});

test("mute and block reasons are escaped the same way", () => {
  const context = dashboard();
  const html = context.Text.renderMarked("Spam: **why** [x](javascript&#58this;alert(1&#41;) <b onmouseover=\"alert(1)\">b</b>\nsecond line");
  assertSafe(html);
  assert.match(html, /^Spam: <strong>why<\/strong> /);
  assert.match(html, /&lt;b onmouseover=&quot;alert\(1\)&quot;&gt;b&lt;\/b&gt;<br>second line$/);
  // Local node links become relative, but cutting the prefix must not leave a scheme behind.
  assert.equal(context.Text.renderMarked("[ok](http://127.0.0.1:42222/epix1abc/?Post:1)"), "<a href=\"/epix1abc/?Post:1\">ok</a>");
  assertSafe(context.Text.renderMarked("[x](http://127.0.0.1:42222javascript:alert(1))"));
});

test("a character reference typed in text shows its character, as it did with marked", () => {
  const context = dashboard();
  const list = feedList(context);
  // The page shows each as the characters it names: Tom & Jerry, x <b> y
  // "q" 'a', and so on.
  for (const text of ["Tom &amp; Jerry", "caf&eacute; &copy; &#169; &#xA9; &#X41; &CounterClockwiseContourIntegral;", "x &lt;b&gt; y &quot;q&quot; &apos;a&apos;"]) {
    assert.equal(list.inlineMarkdown(text), text);
  }
  assert.equal(
    list.inlineMarkdown("**&amp;** _&lt;i&gt;_ [caf&eacute;](https://e.example/)"),
    "<strong>&amp;</strong> <em>&lt;i&gt;</em> <a href=\"https://e.example/\">caf&eacute;</a>"
  );
  assert.equal(context.Text.renderMarked("Spam &amp; scam\n&lt;b&gt;"), "Spam &amp; scam<br>&lt;b&gt;");
  // Any other & shows as typed: no semicolon, no name, a name of one letter
  // or longer than any the browser knows, or a reference markdown cuts.
  assert.equal(list.inlineMarkdown("AT&T; R&D &amp &#; &#x; &#x2g; & amp; &;"), "AT&amp;T; R&amp;D &amp;amp &amp;#; &amp;#x; &amp;#x2g; &amp; amp; &amp;;");
  assert.equal(list.inlineMarkdown("&" + "a".repeat(33) + ";"), "&amp;" + "a".repeat(33) + ";");
  assert.equal(list.inlineMarkdown("&**amp;** &#6`0`; &\\#60;"), "&amp;<strong>amp;</strong> &amp;#6<code>0</code>; &amp;#60;");
  // Code and link targets are not text: they keep every & as typed.
  assert.equal(list.inlineMarkdown("`&amp;`"), "<code>&amp;amp;</code>");
  assert.equal(
    list.inlineMarkdown("[x](https://e.example/?a=1&amp;b=2) <https://e.example/?c&amp;d>"),
    "<a href=\"https://e.example/?a=1&amp;amp;b=2\">x</a> <a href=\"https://e.example/?c&amp;amp;d\">https://e.example/?c&amp;amp;d</a>"
  );
});

test("a character reference never becomes markup, an attribute or a link", () => {
  const list = feedList(dashboard());
  for (const [text, html] of [
    // Text only: the page shows <img ...> and <b ...> as characters.
    ["&lt;img src=x onerror=alert(1)&gt;", "&lt;img src=x onerror=alert(1)&gt;"],
    ["&#60;b onmouseover=&#34;alert(1)&#34;&#62;x&#60;/b&#62;", "&#60;b onmouseover=&#34;alert(1)&#34;&#62;x&#60;/b&#62;"],
    // Brackets spelled as references are no link syntax.
    ["&#91;x&#93;&#40;javascript:alert(1)&#41;", "&#91;x&#93;&#40;javascript:alert(1)&#41;"],
    // A link target is never decoded: these two stay relative links to the
    // text as typed, and "<java&#115;cript:...>" is no autolink at all.
    ["[x](javascript&#58;alert(1)) [y](&#106;avascript:alert(1))", "<a href=\"javascript&amp;#58;alert(1)\">x</a> <a href=\"&amp;#106;avascript:alert(1)\">y</a>"],
    ["<java&#115;cript:alert(1)>", "&lt;java&#115;cript:alert(1)&gt;"],
    // Quotes in a label are text, outside the tag.
    ["[&quot; onmouseover=&quot;alert(1)](https://e.example/)", "<a href=\"https://e.example/\">&quot; onmouseover=&quot;alert(1)</a>"],
  ]) {
    assert.equal(list.inlineMarkdown(text), html);
    assertSafe(html);
  }
});

test("long hostile text renders in linear time", () => {
  const context = dashboard();
  const inputs = ["*", "_", "`", "[", "<", "**a", "[a](b", "`a``", "&a", "&#1"].map(unit => unit.repeat(Math.ceil(20000 / unit.length)) + "x");
  for (const input of inputs) {
    const started = Date.now();
    context.Text.renderMarked(input);
    assert.ok(Date.now() - started < 1000, JSON.stringify(input.slice(0, 12)) + " took " + (Date.now() - started) + " ms");
  }
});
