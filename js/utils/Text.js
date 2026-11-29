(function() {

  class MarkedRenderer extends marked.Renderer {
    image(href, title, text) {
      return "<code>![" + text + "](" + href + ")</code>";
    }
  }

  // Inline markdown syntax for Text.renderInlineMarkdown. A rule only finds
  // the syntax: whatever it captures is escaped, or rendered again by these
  // rules, before it reaches the html. Each alternation inside a repetition
  // starts on different characters, so no rule can backtrack exponentially,
  // and a run of backticks that opens no code span is passed over whole.
  var INLINE_RULES = {
    escape: /^\\([\\`*{}\[\]()#+\-.!_>])/,
    autolink: /^<([a-zA-Z][a-zA-Z0-9+.\-]*:[^\s<>]+)>/,
    link: /^(!?)\[((?:\[[^\[\]]*\]|[^\[\]])*)\]\(\s*<?((?:[^\s<>()]|\([^\s<>()]*\))*)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/,
    strong: /^\*\*((?:[^*]|\*(?!\*))+?)\*\*(?!\*)|^__((?:[^_]|_(?!_))+?)__(?!_)/,
    em: /^\*((?:[^*]|\*\*(?:[^*]|\*(?!\*))+?\*\*)+?)\*(?!\*)|^_((?:[^_]|__(?:[^_]|_(?!_))+?__)+?)_(?!\w)/,
    code: /^(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/,
    text: /^(?:`+|[\s\S]+?(?=[\\<!\[_*`]|$))/
  };

  class Text {
    toColor(text, saturation, lightness) {
      if (saturation == null) saturation = 55;
      if (lightness == null) lightness = 55;
      var hash = 0;
      for (var i = 0; i <= text.length - 1; i++) {
        hash += text.charCodeAt(i) * i;
        hash = hash % 1777;
      }
      return "hsl(" + (hash % 360) + "," + saturation + "%," + lightness + "%)";
    }

    // Deterministic pick from the four Epix brand colors, as a css class so
    // each theme can tune the actual hue (cyan and teal need darkening on
    // light surfaces). Used for the site dots and the feed fallback rings so
    // one address always gets one bucket everywhere.
    toBrandClass(text) {
      var classes = ["b-cyan", "b-teal", "b-indigo", "b-purple"];
      var hash = 0;
      for (var i = 0; i <= text.length - 1; i++) {
        hash += text.charCodeAt(i) * (i + 7);
        hash = hash % 100003;
      }
      return classes[hash % classes.length];
    }

    // Mute and block reasons are written by other xites and filter lists.
    // The sanitize option of this old marked lets "javascript&#58..." links
    // through, so they get the same escaped inline markdown as the feed,
    // keeping their line breaks.
    renderMarked(text) {
      return this.fixHtmlLinks(this.renderInlineMarkdown(text).replace(/\r\n?|\n/g, "<br>"));
    }

    // Inline markdown written by other people (feed excerpts, mute and block
    // reasons) as html that is safe for innerHTML. Every character is
    // escaped (text keeps its character references, see escapeText); the
    // only markup is what this builds: strong, em, code, and links whose
    // href passes safeHref, with no other attribute. Raw html shows as text
    // and images are left out.
    renderInlineMarkdown(text, in_link, depth) {
      var src = text == null ? "" : String(text);
      var out = "";
      var cap, href, label;
      depth = depth || 0;
      if (depth > 8) {
        return this.escapeText(src);
      }
      while (src) {
        if ((cap = INLINE_RULES.escape.exec(src))) {
          out += this.escapeHtml(cap[1]);
        } else if ((cap = INLINE_RULES.autolink.exec(src))) {
          href = in_link ? null : this.safeHref(cap[1]);
          out += href === null ? this.escapeHtml(cap[0]) : '<a href="' + this.escapeHtml(href) + '">' + this.escapeHtml(cap[1]) + "</a>";
        } else if ((cap = INLINE_RULES.link.exec(src))) {
          if (!cap[1]) {
            label = this.renderInlineMarkdown(cap[2], true, depth + 1);
            href = in_link ? null : this.safeHref(cap[3]);
            out += href === null ? label : '<a href="' + this.escapeHtml(href) + '">' + label + "</a>";
          }
        } else if ((cap = INLINE_RULES.strong.exec(src))) {
          out += "<strong>" + this.renderInlineMarkdown(cap[1] || cap[2], in_link, depth + 1) + "</strong>";
        } else if ((cap = INLINE_RULES.em.exec(src))) {
          out += "<em>" + this.renderInlineMarkdown(cap[1] || cap[2], in_link, depth + 1) + "</em>";
        } else if ((cap = INLINE_RULES.code.exec(src))) {
          out += "<code>" + this.escapeHtml(cap[2].trim()) + "</code>";
        } else {
          cap = INLINE_RULES.text.exec(src);
          out += this.escapeText(cap[0]);
        }
        src = src.slice(cap[0].length);
      }
      return out;
    }

    // A link target from other people, as the browser will read it (tabs
    // and newlines dropped, the ends trimmed), or null unless it is an http,
    // https or epix URL or a relative one: javascript:, data: and every
    // other scheme get no link.
    safeHref(url) {
      var href = String(url == null ? "" : url).replace(/[\t\n\r]/g, "").replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, "");
      var scheme = /^([a-zA-Z][a-zA-Z0-9+.\-]*):/.exec(href);
      if (!href || (scheme && !/^(https?|epix)$/i.test(scheme[1]))) {
        return null;
      }
      return href;
    }

    escapeHtml(text) {
      return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    // Text written by other people, for html text between tags: escapeHtml,
    // but the & of a well-formed character reference ("&amp;", "&eacute;",
    // "&#169;" or "&#xa9;", semicolon included) is kept, so the page shows
    // its character, as it did with marked. In text the browser decodes a
    // reference into characters only, never into markup: "&lt;b&gt;" shows
    // as <b>. Never use this for an href or any other attribute, where
    // "javascript&#58;" would decode to a scheme safeHref never saw.
    escapeText(text) {
      return this.escapeHtml(text).replace(/&amp;(?=(?:#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31});)/g, "&");
    }

    emailLinks(text) {
      return text.replace(/([a-zA-Z0-9]+)@xid.bit/g, "<a href='?to=$1' onclick='return Page.message_create.show(\"$1\")'>$1@xid.bit</a>");
    }

    // Only a path may follow the local node prefix it cuts: otherwise
    // "http://127.0.0.1:42222javascript:..." passes as an http link and
    // comes out as a script link.
    fixHtmlLinks(text) {
      if (window.is_proxy) {
        return text.replace(/href="http:\/\/(127.0.0.1|localhost):42222(?=\/)/g, 'href="http://epix');
      } else {
        return text.replace(/href="http:\/\/(127.0.0.1|localhost):42222(?=\/)/g, 'href="');
      }
    }

    fixLink(link) {
      if (window.is_proxy) {
        var back = link.replace(/http:\/\/(127.0.0.1|localhost):42222/, 'http://epix');
        return back.replace(/http:\/\/epix\/([^\/]+\.bit)/, "http://$1");
      } else {
        return link.replace(/http:\/\/(127.0.0.1|localhost):42222/, '');
      }
    }

    toUrl(text) {
      return text.replace(/[^A-Za-z0-9]/g, "+").replace(/[+]+/g, "+").replace(/[+]+$/, "");
    }

    getSiteUrl(address) {
      if (window.is_proxy) {
        if (address.indexOf(".") >= 0) {
          return "http://" + address + "/";
        } else {
          return "http://epix/" + address + "/";
        }
      } else {
        return "/" + address + "/";
      }
    }

    fixReply(text) {
      return text.replace(/(>.*\n)([^\n>])/gm, "$1\n$2");
    }

    toBitcoinAddress(text) {
      return text.replace(/[^A-Za-z0-9]/g, "");
    }

    jsonEncode(obj) {
      return unescape(encodeURIComponent(JSON.stringify(obj)));
    }

    jsonDecode(obj) {
      return JSON.parse(decodeURIComponent(escape(obj)));
    }

    fileEncode(obj) {
      if (typeof obj === "string") {
        return btoa(unescape(encodeURIComponent(obj)));
      } else {
        return btoa(unescape(encodeURIComponent(JSON.stringify(obj, undefined, '\t'))));
      }
    }

    utf8Encode(s) {
      return unescape(encodeURIComponent(s));
    }

    utf8Decode(s) {
      return decodeURIComponent(escape(s));
    }

    distance(s1, s2) {
      s1 = s1.toLocaleLowerCase();
      s2 = s2.toLocaleLowerCase();
      var next_find_i = 0;
      var next_find = s2[0];
      var extra_parts = {};
      for (var i = 0; i < s1.length; i++) {
        var char = s1[i];
        if (char !== next_find) {
          if (extra_parts[next_find_i]) {
            extra_parts[next_find_i] += char;
          } else {
            extra_parts[next_find_i] = char;
          }
        } else {
          next_find_i++;
          next_find = s2[next_find_i];
        }
      }
      if (extra_parts[next_find_i]) {
        extra_parts[next_find_i] = "";
      }
      var extra_arr = [];
      for (var key in extra_parts) {
        extra_arr.push(extra_parts[key]);
      }
      if (next_find_i >= s2.length) {
        return extra_arr.length + extra_arr.join("").length;
      } else {
        return false;
      }
    }

    parseQuery(query) {
      var params = {};
      var parts = query.split('&');
      for (var i = 0; i < parts.length; i++) {
        var part = parts[i];
        var ref = part.split("=");
        var key = ref[0], val = ref[1];
        if (val) {
          params[decodeURIComponent(key)] = decodeURIComponent(val);
        } else {
          params["url"] = decodeURIComponent(key);
        }
      }
      return params;
    }

    encodeQuery(params) {
      var back = [];
      if (params.url) {
        back.push(params.url);
      }
      for (var key in params) {
        var val = params[key];
        if (!val || key === "url") {
          continue;
        }
        back.push(encodeURIComponent(key) + "=" + encodeURIComponent(val));
      }
      return back.join("&");
    }

    // The search is what someone typed, not a pattern: "fix(" or "a[b" made
    // RegExp throw, and every feed item rendered empty. Split around each
    // case-insensitive match of the literal text; the capture keeps the match
    // as the title spells it. Both pieces stay strings, which maquette
    // writes as text, so a title never becomes markup.
    highlight(text, search) {
      if (!text) {
        return [""];
      }
      var parts = String(text).split(RegExp("(" + String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "i"));
      var back = [];
      for (var i = 0; i < parts.length; i++) {
        if (i % 2) {
          back.push(h("span.highlight", { key: i }, parts[i]));
        } else {
          back.push(parts[i]);
        }
      }
      return back;
    }

    formatSize(size) {
      if (!parseInt(size)) {
        return "";
      }
      var size_mb = size / 1024 / 1024;
      if (size_mb >= 1000) {
        return (size_mb / 1024).toFixed(1) + " GB";
      } else if (size_mb >= 100) {
        return size_mb.toFixed(0) + " MB";
      } else if (size / 1024 >= 1000) {
        return size_mb.toFixed(2) + " MB";
      } else {
        return (size / 1024).toFixed(2) + " KB";
      }
    }
  }

  window.marked_renderer = new MarkedRenderer();

  window.is_proxy = document.location.host === "epix" || window.location.pathname === "/";

  window.Text = new Text();

})();
