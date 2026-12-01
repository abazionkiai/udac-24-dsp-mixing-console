/**
 * UDAC REMOTE launcher — offline connect screen.
 *
 * Job:
 *   1. remember consoles (localStorage address book);
 *   2. probe the PC before navigating — WEB server (http) + CONTROL hub (ws);
 *   3. hand the WebView to the live remote surface with machine params:
 *        http://<host>:<webport>/?remote=1&hub=<host>:<hubport>
 *
 * Deliberately dependency-free: first app open must work offline, before
 * anything is reachable, with zero build step.
 */
(function () {
  "use strict";

  var BOOK_KEY = "udac-remote-book";
  var PROBE_MS = 5000;

  var $ = function (id) { return document.getElementById(id); };
  var hostEl = $("host");
  var webportEl = $("webport");
  var hubportEl = $("hubport");
  var connectBtn = $("connectBtn");
  var connectLabel = $("connectLabel");
  var probeWebEl = $("probeWeb");
  var probeHubEl = $("probeHub");
  var probeWebState = $("probeWebState");
  var probeHubState = $("probeHubState");
  var hint = $("hint");
  var bookCard = $("bookCard");
  var book = $("book");
  var statusLed = $("statusLed");

  // ── helpers ─────────────────────────────────────────────────────────────

  function setProbe(el, stateEl, state, label) {
    el.className = "probe " + state;
    stateEl.textContent = label;
  }

  function setHint(text, isError) {
    hint.textContent = text;
    hint.className = "hint" + (isError ? " err" : "");
  }

  function busy(on, label) {
    connectBtn.disabled = on;
    connectBtn.className = "primary-btn" + (on ? " busy" : "");
    connectLabel.textContent = label || (on ? "PROBING…" : "CONNECT");
  }

  function parseHostInput(raw) {
    var s = String(raw || "").trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/.*$/, "");
    if (!s) return null;
    var extractedPort = null;
    // Handle "[ipv6]:port" or "host:port" (matches what the desktop console prints).
    var bracketMatch = /^(\[[0-9a-f:]+\])(?::(\d+))?$/i.exec(s);
    if (bracketMatch) {
      s = bracketMatch[1];
      if (bracketMatch[2]) extractedPort = normalizePort(bracketMatch[2], null);
    } else if (/^[^:]+:\d+$/.test(s)) {
      var idx = s.lastIndexOf(":");
      extractedPort = normalizePort(s.slice(idx + 1), null);
      s = s.slice(0, idx);
    }
    var ok = /^(\[[0-9a-f:]+\]|[a-z0-9][a-z0-9.\-_]*)$/i.test(s);
    return ok ? { host: s, port: extractedPort } : null;
  }

  function normalizePort(raw, fallback) {
    var p = parseInt(String(raw || "").trim(), 10);
    return p > 0 && p < 65536 ? p : fallback;
  }

  // ── probes ──────────────────────────────────────────────────────────────

  /** opaque fetch: resolves when the TCP+HTTP round-trip answers */
  function probeWebServer(host, port) {
    return new Promise(function (resolve) {
      var ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
      var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, PROBE_MS);
      fetch("http://" + host + ":" + port + "/", { mode: "no-cors", signal: ctrl ? ctrl.signal : undefined })
        .then(function () { clearTimeout(timer); resolve(true); })
        .catch(function () { clearTimeout(timer); resolve(false); });
    });
  }

  /** raw engine.io websocket handshake: onopen === hub reachable */
  function probeHub(host, port) {
    return new Promise(function (resolve) {
      var settled = false;
      var done = function (ok) { if (!settled) { settled = true; resolve(ok); } };
      var ws;
      try {
        ws = new WebSocket("ws://" + host + ":" + port + "/?EIO=4&transport=websocket");
      } catch (e) { done(false); return; }
      var timer = setTimeout(function () { try { ws.close(); } catch (e) {} done(false); }, PROBE_MS);
      ws.onopen = function () { clearTimeout(timer); try { ws.close(); } catch (e) {} done(true); };
      ws.onerror = function () { clearTimeout(timer); done(false); };
      ws.onclose = function () { clearTimeout(timer); done(false); };
    });
  }

  // ── address book ────────────────────────────────────────────────────────

  function loadBook() {
    try { return JSON.parse(localStorage.getItem(BOOK_KEY) || "[]"); } catch (e) { return []; }
  }

  function saveBook(entry) {
    var list = loadBook().filter(function (e) { return e.host !== entry.host; });
    list.unshift({ host: entry.host, webport: entry.webport, hubport: entry.hubport, at: Date.now() });
    try { localStorage.setItem(BOOK_KEY, JSON.stringify(list.slice(0, 8))); } catch (e) {}
    renderBook();
  }

  function forget(host) {
    try {
      localStorage.setItem(BOOK_KEY, JSON.stringify(loadBook().filter(function (e) { return e.host !== host; })));
    } catch (e) {}
    renderBook();
  }

  function renderBook() {
    var list = loadBook();
    bookCard.hidden = list.length === 0;
    book.innerHTML = "";
    list.forEach(function (e) {
      var row = document.createElement("div");
      row.className = "book-entry";

      var dot = document.createElement("span");
      dot.className = "be-dot";

      var main = document.createElement("div");
      main.className = "be-main";
      var h = document.createElement("div");
      h.className = "be-host";
      h.textContent = e.host;
      var meta = document.createElement("div");
      meta.className = "be-meta";
      var ago = Math.max(1, Math.round((Date.now() - (e.at || Date.now())) / 60000));
      meta.textContent = "WEB " + e.webport + " · HUB " + e.hubport + " · " + ago + " MIN AGO";
      main.appendChild(h);
      main.appendChild(meta);

      var go = document.createElement("span");
      go.className = "be-go";
      go.textContent = "CONNECT";

      var forgetBtn = document.createElement("button");
      forgetBtn.className = "mini-btn";
      forgetBtn.textContent = "×";
      forgetBtn.title = "Forget " + e.host;
      forgetBtn.setAttribute("aria-label", "Forget " + e.host);

      row.appendChild(dot);
      row.appendChild(main);
      row.appendChild(go);
      row.appendChild(forgetBtn);

      row.addEventListener("click", function (ev) {
        if (ev.target === forgetBtn) { forget(e.host); return; }
        hostEl.value = e.host;
        webportEl.value = e.webport;
        hubportEl.value = e.hubport;
        connect();
      });

      book.appendChild(row);
    });
  }

  // ── connect flow ────────────────────────────────────────────────────────

  function connect() {
    var parsed = parseHostInput(hostEl.value);
    var host = parsed ? parsed.host : null;
    if (parsed && parsed.port) {
      hostEl.value = parsed.host;
      webportEl.value = String(parsed.port);
    }
    var webport = normalizePort(webportEl.value, 3000);
    var hubport = normalizePort(hubportEl.value, 3035);

    if (!host) {
      setHint("Enter the PC address — an IP like 192.168.1.20 or a hostname like studio-pc.local", true);
      hostEl.focus();
      return;
    }

    busy(true);
    statusLed.className = "link-led";
    setProbe(probeWebEl, probeWebState, "wait", "PROBING");
    setProbe(probeHubEl, probeHubState, "wait", "PROBING");
    setHint("Reaching " + host + " — make sure the console is running and the phone is on the same Wi-Fi.");

    Promise.all([probeWebServer(host, webport), probeHub(host, hubport)]).then(function (r) {
      var webOk = r[0];
      var hubOk = r[1];

      setProbe(probeWebEl, probeWebState, webOk ? "ok" : "err", webOk ? "ONLINE" : "UNREACHABLE");
      setProbe(probeHubEl, probeHubState, hubOk ? "ok" : "err", hubOk ? "ONLINE" : "UNREACHABLE");
      statusLed.className = "link-led " + (webOk && hubOk ? "ok" : "err");

      if (!webOk && !hubOk) {
        busy(false);
        setHint("Nothing answered at " + host + ". Check: same Wi-Fi network, the UDAC console is running on the PC, and Windows allowed UDAC through the firewall (private networks).", true);
        return;
      }
      if (webOk && !hubOk) {
        busy(false);
        setHint("The console website answered but the CONTROL LINK did not — the remote hub (port " + hubport + ") is not running on the PC. Start the desktop app (it starts the hub automatically) or run mini-services/remote-hub.", true);
        return;
      }
      if (!webOk && hubOk) {
        busy(false);
        setHint("The control link is up but the website (port " + webport + ") is unreachable — the console web server is not running on that port.", true);
        return;
      }

      // both live — remember and hand over to the remote surface
      saveBook({ host: host, webport: webport, hubport: hubport });
      busy(true, "OPENING…");
      setHint("Link verified — opening the live control surface…");
      window.location.assign(
        "http://" + host + ":" + webport + "/?remote=1&hub=" + encodeURIComponent(host + ":" + hubport)
      );
    });
  }

  connectBtn.addEventListener("click", connect);
  hostEl.addEventListener("keydown", function (e) { if (e.key === "Enter") connect(); });
  webportEl.addEventListener("keydown", function (e) { if (e.key === "Enter") connect(); });
  hubportEl.addEventListener("keydown", function (e) { if (e.key === "Enter") connect(); });
  $("clearBook").addEventListener("click", function () {
    try { localStorage.removeItem(BOOK_KEY); } catch (e) {}
    renderBook();
  });

  // prefill with the most recent console
  var last = loadBook()[0];
  if (last) {
    hostEl.value = last.host;
    webportEl.value = last.webport;
    hubportEl.value = last.hubport;
  }
  renderBook();
  setHint("Run the UDAC console on your PC, then enter the address it shows in the PHONE REMOTE panel.");
})();
