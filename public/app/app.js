"use strict";
// Gatekeeper settings Mini App. Plain browser JavaScript, no build step.
// Every request carries `Authorization: tma <initData>`; the server checks its HMAC.
(function () {
  const tg = window.Telegram && window.Telegram.WebApp;
  const root = document.getElementById("root");
  const status = document.getElementById("status");

  const THRESHOLDS = [
    ["report", "Report"],
    ["delete", "Delete"],
    ["mute", "Mute"],
    ["ban", "Ban"],
  ];
  const AUDIT_LABELS = {
    captcha_started: "captcha sent",
    captcha_passed: "passed captcha",
    captcha_failed: "failed captcha",
    captcha_expired: "captcha timed out",
    captcha_skipped: "added by an admin",
    message_deleted: "message deleted",
    user_muted: "muted",
    user_banned: "banned",
    user_kicked: "removed",
    user_unmuted: "unmuted",
    user_unbanned: "unbanned",
    reported: "reported",
    verdict_spam: "admin: spam",
    verdict_ham: "admin: not spam",
    settings_changed: "settings changed",
  };

  function setStatus(text) {
    status.textContent = text;
  }

  async function api(path, options) {
    const response = await fetch("/api" + path, {
      ...options,
      headers: {
        Authorization: "tma " + tg.initData,
        "Content-Type": "application/json",
      },
    });
    const body = await response.json().catch(function () {
      return {};
    });
    if (!response.ok) {
      const issues = (body.issues || []).map(function (i) {
        return (i.path ? i.path + ": " : "") + i.message;
      });
      throw new Error([body.error || "HTTP " + response.status].concat(issues).join("\n"));
    }
    return body;
  }

  function getPath(obj, path) {
    return path.split(".").reduce(function (o, k) {
      return o === null || o === undefined ? undefined : o[k];
    }, obj);
  }

  function setPath(obj, path, value) {
    const keys = path.split(".");
    let o = obj;
    for (let i = 0; i < keys.length - 1; i++) {
      o[keys[i]] = o[keys[i]] || {};
      o = o[keys[i]];
    }
    o[keys[keys.length - 1]] = value;
  }

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function chatIdFromLaunch() {
    const fromQuery = new URLSearchParams(location.search).get("chat");
    const fromStart = tg.initDataUnsafe && tg.initDataUnsafe.start_param;
    const raw = fromQuery || fromStart || "";
    return /^-?\d+$/.test(raw) ? raw : null;
  }

  async function showPicker() {
    const data = await api("/chats");
    root.replaceChildren(el("h1", "Pick a group"));
    if (data.chats.length === 0) {
      root.append(
        el("p", "No groups yet. Run /settings in a group where you are an admin.", "hint"),
      );
      return;
    }
    const list = el("div", undefined, "picker");
    data.chats.forEach(function (chat) {
      const button = el("button", chat.title || String(chat.id));
      button.type = "button";
      button.addEventListener("click", function () {
        void showSettings(String(chat.id));
      });
      list.append(button);
    });
    root.append(list);
  }

  function renderThresholds(scope, settings) {
    scope.querySelectorAll("[data-threshold]").forEach(function (box) {
      const key = box.getAttribute("data-threshold");
      const label = THRESHOLDS.find(function (t) {
        return t[0] === key;
      })[1];
      const value = settings.thresholds[key];
      const enabled = el("input");
      enabled.type = "checkbox";
      enabled.checked = value !== null;
      enabled.setAttribute("aria-label", "Enable " + label);
      const range = el("input");
      range.type = "range";
      range.min = "0";
      range.max = "100";
      range.step = "0.5";
      range.value = String(Math.round((value === null ? 0.9 : value) * 1000) / 10);
      range.disabled = value === null;
      range.setAttribute("aria-label", label + " threshold");
      const out = el("output", value === null ? "off" : range.value + "%");
      enabled.addEventListener("change", function () {
        range.disabled = !enabled.checked;
        out.textContent = enabled.checked ? range.value + "%" : "off";
      });
      range.addEventListener("input", function () {
        out.textContent = range.value + "%";
      });
      box.replaceChildren(enabled, el("span", label), range, out);
      box.dataset.key = key;
    });
  }

  function collect(scope) {
    const patch = {};
    scope.querySelectorAll("[data-path]").forEach(function (input) {
      const path = input.getAttribute("data-path");
      let value;
      if (input.type === "checkbox") value = input.checked;
      else if (input.type === "number") value = Number(input.value);
      else if (input.dataset.list) {
        value = input.value
          .split("\n")
          .map(function (s) {
            return s.trim();
          })
          .filter(Boolean);
      } else if (input.dataset.number) value = input.value === "" ? null : Number(input.value);
      else value = input.value;
      setPath(patch, path, value);
    });
    patch.thresholds = {};
    scope.querySelectorAll("[data-threshold]").forEach(function (box) {
      const inputs = box.querySelectorAll("input");
      patch.thresholds[box.dataset.key] = inputs[0].checked
        ? Math.round(Number(inputs[1].value) * 10) / 1000
        : null;
    });
    return patch;
  }

  function fill(scope, data) {
    scope.querySelectorAll("[data-text]").forEach(function (node) {
      node.textContent = getPath(data, node.getAttribute("data-text"));
    });
    scope.querySelectorAll("[data-show]").forEach(function (node) {
      const expr = node.getAttribute("data-show");
      const negate = expr.startsWith("!");
      const value = Boolean(getPath(data, negate ? expr.slice(1) : expr));
      node.hidden = negate ? value : !value;
    });

    const logChat = scope.querySelector("#log-chat");
    logChat.append(new Option("This group", ""));
    data.logChats.forEach(function (chat) {
      logChat.append(new Option(chat.title || String(chat.id), String(chat.id)));
    });

    scope.querySelectorAll("[data-path]").forEach(function (input) {
      const value = getPath(data.settings, input.getAttribute("data-path"));
      if (input.type === "checkbox") input.checked = Boolean(value);
      else if (input.dataset.list) input.value = (value || []).join("\n");
      else input.value = value === null || value === undefined ? "" : String(value);
    });
    renderThresholds(scope, data.settings);

    const m = data.model;
    scope.querySelector("#model-summary").textContent =
      "Trained on " +
      m.chat.spam +
      " spam and " +
      m.chat.ham +
      " normal messages in this group, " +
      m.global.spam +
      " / " +
      m.global.ham +
      " across all groups.";

    const s = data.stats;
    const stats = scope.querySelector("#stats");
    [
      ["Messages checked", s.messages],
      ["Joins", s.joins],
      ["Passed captcha", s.passed],
      ["Removed by captcha", s.failed],
      ["Deleted", s.deleted],
      ["Muted", s.muted],
      ["Banned", s.banned],
      ["Reported", s.reported],
      ["Admin verdicts: spam / not spam", s.verdictSpam + " / " + s.verdictHam],
    ].forEach(function (pair) {
      stats.append(el("dt", pair[0]), el("dd", String(pair[1])));
    });
  }

  async function loadAudit(scope, chatId) {
    const data = await api("/chats/" + chatId + "/audit?limit=20");
    const list = scope.querySelector("#audit");
    list.replaceChildren();
    if (data.entries.length === 0) list.append(el("li", "Nothing yet."));
    data.entries.forEach(function (e) {
      const when = new Date(e.at).toLocaleString();
      const who = e.actor === "admin" ? "admin " + e.actorId : e.actor;
      const target = e.targetUserId ? " → " + e.targetUserId : "";
      list.append(
        el("li", when + " · " + who + " · " + (AUDIT_LABELS[e.action] || e.action) + target),
      );
    });
  }

  async function showSettings(chatId) {
    setStatus("Loading…");
    const data = await api("/chats/" + chatId);
    const template = document.getElementById("settings-template");
    const scope = template.content.cloneNode(true);
    fill(scope, data);
    root.replaceChildren(scope);
    void loadAudit(root, chatId).catch(function () {});

    const error = root.querySelector("#error");
    async function save() {
      error.hidden = true;
      if (tg.MainButton) tg.MainButton.showProgress();
      try {
        const result = await api("/chats/" + chatId + "/settings", {
          method: "PUT",
          body: JSON.stringify(collect(root)),
        });
        if (tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("success");
        if (tg.showPopup)
          tg.showPopup({ message: result.changed.length ? "Saved." : "Nothing changed." });
        void loadAudit(root, chatId).catch(function () {});
      } catch (e) {
        error.textContent = e.message;
        error.hidden = false;
        if (tg.HapticFeedback) tg.HapticFeedback.notificationOccurred("error");
      } finally {
        if (tg.MainButton) tg.MainButton.hideProgress();
      }
    }
    root.querySelector("#save").addEventListener("click", save);
    if (tg.MainButton && tg.initData) {
      document.body.classList.add("tg");
      tg.MainButton.setText("Save");
      tg.MainButton.onClick(save);
      tg.MainButton.show();
    }
  }

  async function start() {
    if (!tg || !tg.initData) {
      setStatus("Open this page from the bot in Telegram (/settings in your group).");
      return;
    }
    tg.ready();
    tg.expand();
    const chatId = chatIdFromLaunch();
    try {
      if (chatId) await showSettings(chatId);
      else await showPicker();
    } catch (e) {
      root.replaceChildren(el("p", e.message, "error"));
    }
  }

  void start();
})();
