"use client";
/**
 * ▸ REMOTE CONTROL PANEL — the host-side management surface for phone
 * remotes ( popover in the TopBar ).
 *
 * One secure place for the whole phone story:
 *   · the 6-digit PAIRING CODE a phone must enter (rotates, expires);
 *   · the connected phones list — name, live status, kick per phone;
 *   · the READ-ONLY policy switch (listen-only phones in one click);
 *   · the plain-language pairing instructions.
 */
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Smartphone, RotateCw, Ban, Radio, QrCode, Download } from "lucide-react";
import { LED } from "@/components/console/controls";
import type { RemoteHostState } from "./hooks/useRemoteHost";

/** One-tap install path for the phone: the newest UDAC Remote release APK. */
const APK_RELEASES_URL =
  "https://github.com/abazionkiai/udac-24-dsp-mixing-console/releases/latest";

function fmtRemaining(ms: number): string {
  if (ms <= 0) return "EXPIRED";
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Offline-rendered QR of the releases page — scan with the phone camera. */
function useReleaseQr(): string | null {
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(APK_RELEASES_URL, { margin: 1, width: 128, errorCorrectionLevel: "M" })
      .then((url: string) => {
        if (alive) setDataUrl(url);
      })
      .catch(() => {
        /* QR is decoration-with-a-link — the URL text is always shown too */
      });
    return () => {
      alive = false;
    };
  }, []);
  return dataUrl;
}

export default function RemoteControlPanel({ remote }: { remote: RemoteHostState }) {
  const [now, setNow] = useState(() => Date.now());
  // machine-provided phone address (Electron shell passes ?lanip=&webport=) —
  // null in sandbox/gateway mode where every device uses the same origin
  const [phoneUrl, setPhoneUrl] = useState<string | null>(null);
  const releaseQr = useReleaseQr();
  useEffect(() => {
    const iv = window.setInterval(() => setNow(Date.now()), 1000);
    try {
      const q = new URLSearchParams(window.location.search);
      const ip = q.get("lanip");
      const wp = q.get("webport");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- machine-provided address must load AFTER hydration (same pattern as useRemoteClient's persisted identity)
      if (ip) setPhoneUrl(`http://${ip}${wp && wp !== "80" ? `:${wp}` : ""}`);
    } catch { /* noop */ }
    return () => window.clearInterval(iv);
  }, []);

  const active = remote.remotes.filter((r) => r.connected).length;
  const codeLeft = remote.codeExp != null ? remote.codeExp - now : 0;

  // pill state — the operator reads the phone story at a glance
  const pillLabel = !remote.hubConnected
    ? "REMOTE OFFLINE"
    : remote.error != null
      ? "REMOTE BUSY"
      : active > 0
        ? `REMOTE · ${active} PHONE${active > 1 ? "S" : ""}`
        : "PHONE REMOTE";
  const pillTone = !remote.hubConnected || remote.error != null ? "off" : active > 0 ? "active" : "idle";

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          className="flex items-center gap-1.5 h-8 px-2.5 rounded-sm border transition-colors"
          style={{
            borderColor:
              pillTone === "active"
                ? "var(--sig-green-dim)"
                : pillTone === "off"
                  ? "var(--console-border)"
                  : "var(--sig-cyan-dim)",
            background:
              pillTone === "active"
                ? "rgba(52,209,123,0.10)"
                : pillTone === "idle"
                  ? "rgba(53,214,224,0.08)"
                  : "transparent",
          }}
          title="Phone remote control — pairing code, connected phones, read-only policy"
          aria-label="Phone remote control panel"
        >
          <Smartphone
            size={11}
            className={
              pillTone === "active"
                ? "text-[var(--sig-green)]"
                : pillTone === "idle"
                  ? "text-[var(--sig-cyan)]"
                  : "text-[var(--console-text-faint)]"
            }
          />
          <span
            className="text-[9px] font-bold tracking-[0.12em] whitespace-nowrap"
            style={{
              color:
                pillTone === "active"
                  ? "var(--sig-green)"
                  : pillTone === "idle"
                    ? "var(--sig-cyan)"
                    : "var(--console-text-faint)",
            }}
          >
            {pillLabel}
          </span>
          {active > 0 && <LED on color="green" size={4} />}
        </button>
      </PopoverTrigger>

      <PopoverContent
        side="bottom"
        align="end"
        className="w-[340px] p-0 rounded-md border border-[var(--console-border)] bg-[var(--console-panel)] shadow-2xl"
      >
        <div className="px-3 h-9 flex items-center gap-2 border-b border-[var(--console-border)]">
          <Radio size={11} className="text-[var(--sig-cyan)]" />
          <span className="text-[10px] font-bold tracking-[0.16em] text-[var(--console-text)]">
            PHONE REMOTE · LIVE CONTROL
          </span>
          <div className="flex-1" />
          <span className="text-[8px] tracking-widest text-[var(--console-text-faint)]">SECURE PAIRING</span>
        </div>

        <div className="p-3 flex flex-col gap-3">
          {remote.error != null ? (
            <div className="well px-2.5 py-2 flex items-start gap-2" style={{ borderColor: "var(--console-red)" }}>
              <Ban size={12} className="text-[var(--console-red)] shrink-0 mt-0.5" />
              <span className="text-[9px] leading-relaxed text-[var(--console-text-dim)]">{remote.error}</span>
            </div>
          ) : !remote.hubConnected ? (
            <div className="well px-2.5 py-2 flex items-center gap-2">
              <span className="text-[9px] text-[var(--console-text-faint)]">
                Remote hub unreachable — phones cannot pair right now.
              </span>
            </div>
          ) : (
            <>
              {/* pairing code — the phone's one-time ticket */}
              <div className="well px-3 py-2.5 flex flex-col gap-1.5">
                <div className="flex items-center gap-2">
                  <span className="console-label">PAIRING CODE</span>
                  <div className="flex-1" />
                  <span className="console-num text-[8px] text-[var(--console-text-faint)]">
                    {fmtRemaining(codeLeft)}
                  </span>
                  <button
                    className="bezel-btn"
                    onClick={remote.rotateCode}
                    title="Rotate the pairing code now (any code previously shown stops working immediately)"
                  >
                    <RotateCw size={9} /> ROTATE
                  </button>
                </div>
                <div
                  className="lcd-big text-center tracking-[0.42em] text-[26px] leading-none select-none"
                  style={{ textIndent: "0.42em" }}
                >
                  {remote.code ?? "— — —"}
                </div>
                {phoneUrl ? (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-1.5">
                      <QrCode size={9} className="text-[var(--sig-cyan)] shrink-0" />
                      <span className="console-label shrink-0">PHONE ADDRESS</span>
                      <div className="flex-1" />
                    </div>
                    <span className="lcd text-[12px] tracking-wide select-all break-all">{phoneUrl}</span>
                    <span className="text-[8px] leading-relaxed text-[var(--console-text-faint)]">
                      Install the UDAC REMOTE app on the phone (APK) or open this address in its browser →
                      the REMOTE surface opens → enter the code above. Same Wi-Fi network as this PC;
                      allow UDAC through the Windows firewall prompt on first run.
                    </span>
                  </div>
                ) : (
                  <span className="text-[8px] leading-relaxed text-[var(--console-text-faint)]">
                    On the phone: open the SAME address as this console → the REMOTE surface opens → enter this
                    code. Codes expire in 10 minutes; rotating instantly invalidates the old one.
                  </span>
                )}
              </div>

              {/* get the android app — QR straight to the release APK */}
              <div className="well px-2.5 py-2 flex items-center gap-2.5">
                <a
                  href={APK_RELEASES_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="shrink-0"
                  title="UDAC Remote releases — signed, installable APK"
                  aria-label="Open the UDAC Remote releases page"
                >
                  {releaseQr ? (
                    <img
                      src={releaseQr}
                      alt="QR code — scan with the phone camera to open the UDAC Remote release page"
                      width={56}
                      height={56}
                      className="rounded-sm bg-white p-0.5"
                    />
                  ) : (
                    <div className="w-[56px] h-[56px] rounded-sm flex items-center justify-center bg-white/10">
                      <QrCode size={20} className="text-[var(--console-text-faint)]" />
                    </div>
                  )}
                </a>
                <div className="flex flex-col gap-0.5 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Download size={9} className="text-[var(--sig-cyan)] shrink-0" />
                    <span className="console-label">GET THE ANDROID APP</span>
                  </div>
                  <span className="text-[8px] leading-relaxed text-[var(--console-text-faint)]">
                    Scan with the phone camera → open in the phone browser (signed in to GitHub) → tap the
                    release APK → allow “install unknown apps” once → install. Then connect to this console.
                  </span>
                </div>
              </div>

              {/* policy — read-only switch */}
              <div className="flex items-center gap-2 px-1">
                <span className="console-label">PHONES READ-ONLY</span>
                <button
                  role="switch"
                  aria-checked={remote.readOnly}
                  aria-label="Phones read-only policy"
                  onClick={() => remote.setReadOnly(!remote.readOnly)}
                  className="relative w-[38px] h-[20px] rounded-full border transition-colors shrink-0"
                  style={{
                    borderColor: remote.readOnly ? "var(--console-red)" : "var(--console-border-hi)",
                    background: remote.readOnly ? "rgba(248,113,113,0.18)" : "var(--console-panel-3)",
                  }}
                  title="Read-only: phones watch levels and settings but every control is locked"
                >
                  <span
                    className="absolute top-[2px] w-[14px] h-[14px] rounded-full transition-all"
                    style={{
                      left: remote.readOnly ? 20 : 2,
                      background: remote.readOnly ? "var(--console-red)" : "var(--console-text-dim)",
                    }}
                  />
                </button>
                <span className="text-[8px] tracking-wider text-[var(--console-text-faint)] truncate">
                  {remote.readOnly ? "PHONES LOCKED — WATCH ONLY" : "PHONES HAVE FULL CONTROL"}
                </span>
              </div>

              {/* connected phones */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2 px-1">
                  <span className="console-label">CONNECTED PHONES</span>
                  <div className="flex-1" />
                  <span className="console-num text-[8px] text-[var(--console-text-faint)]">
                    {active}/{remote.remotes.length}
                  </span>
                </div>
                {remote.remotes.length === 0 ? (
                  <div className="well px-2.5 py-2 text-[9px] text-[var(--console-text-faint)]">
                    No phones paired yet. The pairing itself is the security gate — nothing is shared before the
                    code is entered.
                  </div>
                ) : (
                  <div className="flex flex-col gap-1 max-h-40 overflow-y-auto console-scroll">
                    {remote.remotes.map((r) => (
                      <div
                        key={r.id}
                        className="well px-2 py-1.5 flex items-center gap-2"
                        title={`${r.name} — paired ${new Date(r.joinedAt).toLocaleTimeString("en-GB")}`}
                      >
                        <LED on={r.connected} color={r.connected ? "green" : "amber"} size={5} />
                        <span className="text-[10px] font-semibold text-[var(--console-text)] truncate flex-1">
                          {r.name.toUpperCase()}
                        </span>
                        <span className="text-[7.5px] tracking-widest text-[var(--console-text-faint)] shrink-0">
                          {r.connected ? "LIVE" : "DROPPED"}
                        </span>
                        <button
                          className="bezel-btn danger"
                          onClick={() => remote.kick(r.id)}
                          title={`Disconnect ${r.name} now — its session token dies with the kick`}
                        >
                          <Ban size={9} /> KICK
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="text-[7.5px] leading-relaxed text-[var(--console-text-faint)] px-1">
                Every command a phone sends is validated twice (hub + console), rate-limited, audited into the
                console log as REMOTE entries, and clamped to safe ranges. The console stays the single
                authority — phones never push state, they send control intents.
              </div>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
