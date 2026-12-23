import { CaptchaWidget } from "/captcha-widget.js";

const $ = (id) => document.getElementById(id);
// crypto.randomUUID needs a secure context (HTTPS or localhost); getRandomValues also works over plain HTTP on a LAN IP.
const newDeviceId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
const deviceId = localStorage.getItem("cw-device") ?? newDeviceId();
localStorage.setItem("cw-device", deviceId);

const MSG = {
  vi: "Chúng tôi đã phát hiện bạn không có hoạt động gì trong phiên LIVE hiện tại của mình. Hãy hoàn tất quá trình xác minh để tiếp tục phiên LIVE này.",
  en: "We noticed no activity in your current LIVE. Complete the check to keep this LIVE going.",
};

let room = null;
let widget = null;
let clockSkew = 0;
let countdownTimer = null;

const headers = { "content-type": "application/json", "x-device-id": deviceId };
const api = async (path, body) => {
  const res = await fetch(path, { method: body === undefined ? "GET" : "POST", headers, body: body && JSON.stringify(body) });
  return { ok: res.ok, status: res.status, data: await res.json() };
};
const log = (...a) => {
  $("log").textContent = `${new Date().toLocaleTimeString()}  ${a.join(" ")}\n` + $("log").textContent;
};

function render(view) {
  room = view;
  clockSkew = view.serverNow - Date.now();
  $("status").textContent = view.status;
  $("status").dataset.s = view.status;
  $("idle").disabled = view.status !== "live";
  if (view.status === "checking") openCheck();
  else closeCheck(view.status === "ended" ? `LIVE ended: ${view.endReason}` : null);
}

function openCheck() {
  if ($("backdrop").classList.contains("open")) return;
  const lang = $("lang").value;
  $("m-msg").textContent = MSG[lang];
  $("backdrop").classList.add("open");
  tick();
  countdownTimer = setInterval(tick, 250);

  widget = new CaptchaWidget($("captcha"), {
    scene: "live_inactivity",
    scope: room.scope,
    deviceId,
    lang,
    type: $("type").value || undefined,
    onPass: async (token) => {
      log("captcha passed, sending token to the LIVE service");
      const r = await api(`/demo/live/${room.roomId}/resume`, { token });
      if (r.ok) {
        log("LIVE resumed");
        setTimeout(() => render(r.data), 700);
      } else log("resume rejected:", r.data.reason ?? r.data.error);
    },
    onLocked: (ms) => log(`locked for ${Math.round(ms / 1000)} s`),
    onError: (e) => log("error:", e?.message ?? e),
  });
  widget.start();
}

function closeCheck(reason) {
  if (!$("backdrop").classList.contains("open")) return;
  clearInterval(countdownTimer);
  widget?.destroy();
  widget = null;
  $("backdrop").classList.remove("open");
  if (reason) log(reason);
}

// Display only: the server ends the LIVE at the deadline regardless of this clock.
function tick() {
  const left = Math.max(0, (room.deadline ?? 0) - (Date.now() + clockSkew));
  const s = Math.ceil(left / 1000);
  $("count").textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  if (left <= 0) poll();
}

async function poll() {
  if (!room) return;
  const r = await api(`/demo/live/${room.roomId}`);
  if (r.ok) render(r.data);
}

$("start").onclick = async () => {
  closeCheck();
  const r = await api("/demo/live/start", {});
  log("LIVE started, room", r.data.roomId);
  render(r.data);
};

$("idle").onclick = async () => {
  const r = await api(`/demo/live/${room.roomId}/simulate-inactivity`, {});
  log("inactivity detected by server, check opened");
  render(r.data);
};

// The server also detects inactivity on its own (INACTIVITY_MS). Poll to pick it up.
setInterval(() => room && room.status !== "ended" && poll(), 3000);
