import React, { useState, useEffect, useRef, useCallback } from "react";
import { Mic, Square } from "lucide-react";

/**
 * VoiceToTextButton — Web Speech API recorder with an inline pill UI.
 *
 * Idle: renders a small toolbar-style Mic icon button.
 * Recording: the button expands in-place into a ~320px pill containing a
 *   pulsing red dot, a faux audio waveform, the live interim+final
 *   transcript, an elapsed timer, and a gold stop button.
 *
 * Behavior:
 *  - Click idle button → permission prompt (browser) → recording starts
 *  - Live transcript shown word-by-word (interim) + finalized words
 *  - Click stop → finalize → onTranscript(finalText) → collapse
 *  - Press Esc → cancel → no transcript appended → collapse
 *  - Auto-stop (finalize) after 5s silence (configurable via SILENCE_MS)
 *  - Auto-stop (finalize) after 60s of total recording (MAX_MS)
 *  - Unsupported browser (Firefox) → disabled button with explanatory title
 *
 * The "waveform" is a 6-bar deterministic-random animation (no AudioContext)
 * because requesting microphone permission a second time via getUserMedia
 * just to power a visualizer felt worse than a tasteful fake. The animation
 * rate roughly matches normal speech rhythm.
 *
 * Props:
 *   onTranscript(text)  — called with the finalized transcript on stop
 *                         (NOT called on Esc / error / cancel)
 *   isDisabled          — disable the idle button (e.g. read-only thread)
 *   title               — tooltip text for the idle button
 */

const SILENCE_MS = 5000;
const MAX_MS = 60000;
const WAVEFORM_BARS = 6;

export default function VoiceToTextButton({ onTranscript, isDisabled = false, title = "Voice to text" }) {
  const [isSupported, setIsSupported] = useState(true);
  const [isRecording, setIsRecording] = useState(false);
  const [interimText, setInterimText] = useState("");
  const [finalText, setFinalText] = useState("");
  const [elapsedSec, setElapsedSec] = useState(0);
  const [stopArmed, setStopArmed] = useState(false); // brief checkmark animation

  // Refs for things that must survive re-renders and not race with closures.
  // `finalTextRef` mirrors `finalText` so the .onresult callback can append
  // without stale state, and so the stop() closure can read the most recent
  // value without re-binding.
  const recognitionRef = useRef(null);
  const finalTextRef = useRef("");
  const timerRef = useRef(null);
  const silenceTimerRef = useRef(null);
  const maxTimerRef = useRef(null);
  const stopRef = useRef(null); // late-bound stop fn for use inside r.onend

  useEffect(() => {
    const SR = typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);
    setIsSupported(!!SR);
  }, []);

  const cleanupTimers = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
    if (maxTimerRef.current) clearTimeout(maxTimerRef.current);
    timerRef.current = null;
    silenceTimerRef.current = null;
    maxTimerRef.current = null;
  }, []);

  // stop(commit) — `commit=true` calls onTranscript with the accumulated final
  // text; `commit=false` (Esc / error) discards the transcript.
  // Made idempotent because r.onend may also fire after we already stopped.
  const stop = useCallback((commit) => {
    cleanupTimers();
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      try { rec.stop(); } catch { /* already stopped */ }
    }

    const captured = finalTextRef.current.trim();
    if (commit && captured) {
      // Brief stop-armed flash for visual feedback before the pill collapses.
      setStopArmed(true);
      setTimeout(() => {
        setStopArmed(false);
        onTranscript?.(captured);
        setIsRecording(false);
        setInterimText("");
        setFinalText("");
        setElapsedSec(0);
        finalTextRef.current = "";
      }, 280);
    } else {
      setIsRecording(false);
      setInterimText("");
      setFinalText("");
      setElapsedSec(0);
      finalTextRef.current = "";
    }
  }, [cleanupTimers, onTranscript]);
  stopRef.current = stop;

  const start = useCallback(() => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;

    const r = new SR();
    r.continuous = true;
    r.interimResults = true;
    r.lang = "en-US";

    r.onresult = (event) => {
      let interim = "";
      let appendedFinal = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const t = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          appendedFinal += t;
        } else {
          interim += t;
        }
      }
      if (appendedFinal) {
        const sep =
          finalTextRef.current && !/\s$/.test(finalTextRef.current) ? " " : "";
        finalTextRef.current = finalTextRef.current + sep + appendedFinal.trim();
        setFinalText(finalTextRef.current);
      }
      setInterimText(interim.trim());

      // Reset the silence timer on every result (interim OR final). If the
      // user stops talking, the timer fires after SILENCE_MS and the pill
      // auto-finalizes whatever's been captured.
      if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = setTimeout(() => stopRef.current?.(true), SILENCE_MS);
    };

    r.onerror = (event) => {
      // `no-speech` and `aborted` are normal lifecycle events when the user
      // is quiet or clicks stop quickly — keep the log to debug rather than
      // surfacing as an error to the user.
      const code = event?.error || "unknown";
      if (code === "no-speech" || code === "aborted") {
        console.log(`[VoiceToText] benign error: ${code}`);
      } else {
        console.error(`[VoiceToText] error: ${code}`);
      }
      stopRef.current?.(code === "no-speech"); // commit if no-speech (preserve any earlier final text)
    };

    r.onend = () => {
      // If the engine stopped on its own (timeout, network blip), commit
      // whatever we have. stop() is idempotent so a redundant call is safe.
      if (recognitionRef.current === r) {
        stopRef.current?.(true);
      }
    };

    try {
      r.start();
    } catch (err) {
      console.error("[VoiceToText] start failed:", err?.message || err);
      return;
    }

    recognitionRef.current = r;
    finalTextRef.current = "";
    setFinalText("");
    setInterimText("");
    setElapsedSec(0);
    setIsRecording(true);

    timerRef.current = setInterval(() => setElapsedSec((p) => p + 1), 1000);
    silenceTimerRef.current = setTimeout(() => stopRef.current?.(true), SILENCE_MS);
    maxTimerRef.current = setTimeout(() => stopRef.current?.(true), MAX_MS);
  }, []);

  // Cleanup on unmount: kill any active recognition + timers.
  useEffect(() => {
    return () => {
      cleanupTimers();
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      if (rec) {
        try { rec.stop(); } catch { /* ignore */ }
      }
    };
  }, [cleanupTimers]);

  // Esc cancels (discards transcript). Only listen while recording so the
  // composer's normal Esc behavior is preserved when idle.
  useEffect(() => {
    if (!isRecording) return undefined;
    const handler = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        stopRef.current?.(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [isRecording]);

  // ─── UI ─────────────────────────────────────────────────────────────────
  if (!isSupported) {
    return (
      <button
        type="button"
        disabled
        aria-label="Voice input not supported in this browser"
        title="Voice input not supported in this browser. Try Chrome, Edge, or Safari."
        style={idleButtonStyle(true)}
      >
        <Mic style={{ width: "0.8125rem", height: "0.8125rem", color: "hsl(var(--muted-foreground))" }} />
      </button>
    );
  }

  if (!isRecording) {
    return (
      <button
        type="button"
        onClick={start}
        disabled={isDisabled}
        aria-label="Voice input"
        title={title}
        style={idleButtonStyle(isDisabled)}
        onMouseEnter={(e) => { if (!isDisabled) e.currentTarget.style.transform = "scale(1.06)"; }}
        onMouseLeave={(e) => { e.currentTarget.style.transform = "scale(1)"; }}
      >
        <Mic style={{ width: "0.8125rem", height: "0.8125rem" }} />
      </button>
    );
  }

  const mm = Math.floor(elapsedSec / 60);
  const ss = String(elapsedSec % 60).padStart(2, "0");
  const liveDisplay =
    finalText && interimText ? `${finalText} ${interimText}` :
    finalText || interimText || "Listening…";

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={`Recording, ${elapsedSec} seconds elapsed`}
      style={{
        display: "flex", alignItems: "center", gap: "0.5rem",
        padding: "0.25rem 0.3rem 0.25rem 0.7rem",
        minHeight: "44px",
        width: "320px", maxWidth: "100%",
        borderRadius: "9999px",
        background: "linear-gradient(135deg, #0a0a0a 0%, #1a1a1a 100%)",
        border: "1px solid rgba(255,255,255,0.10)",
        boxShadow: "0 4px 20px rgba(0,0,0,0.30)",
        color: "#a0a0a0",
        fontSize: "0.75rem",
        animation: "vttExpand 200ms ease-out",
        overflow: "hidden",
      }}
    >
      {/* Pulsing red dot */}
      <span
        aria-hidden="true"
        style={{
          width: "8px", height: "8px", borderRadius: "9999px",
          background: "#ef4444",
          boxShadow: "0 0 8px rgba(239,68,68,0.7)",
          animation: "vttPulse 1s ease-in-out infinite",
          flexShrink: 0,
        }}
      />

      <Waveform />

      <div
        style={{
          flex: 1, minWidth: 0,
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
          // RTL trick keeps the most-recent (right-edge) words visible when
          // the transcript exceeds the available width.
          direction: "rtl", textAlign: "left",
        }}
      >
        <span style={{ direction: "ltr", unicodeBidi: "bidi-override", color: "#a0a0a0" }}>
          {finalText ? <span style={{ color: "#d0d0d0" }}>{finalText}</span> : null}
          {finalText && interimText ? " " : ""}
          {interimText ? <span style={{ color: "#777", fontStyle: "italic" }}>{interimText}</span> : null}
          {!finalText && !interimText && <span style={{ color: "#666" }}>Listening…</span>}
        </span>
      </div>

      <span
        style={{ color: "#888", fontVariantNumeric: "tabular-nums", flexShrink: 0, fontSize: "0.6875rem" }}
        aria-hidden="true"
      >
        {mm}:{ss}
      </span>

      <button
        type="button"
        onClick={() => stop(true)}
        aria-label="Stop recording and insert transcript"
        title="Stop and insert (Esc to cancel)"
        style={{
          width: "32px", height: "32px", borderRadius: "9999px",
          background: stopArmed ? "#10b981" : "#d4af37",
          color: "#1a1a1a", border: "none",
          display: "flex", alignItems: "center", justifyContent: "center",
          cursor: "pointer", flexShrink: 0,
          transition: "box-shadow 150ms ease, background 200ms ease, transform 150ms ease",
        }}
        onMouseEnter={(e) => { e.currentTarget.style.boxShadow = "0 0 14px rgba(212,175,55,0.55)"; }}
        onMouseLeave={(e) => { e.currentTarget.style.boxShadow = "none"; }}
      >
        {stopArmed ? (
          <Check />
        ) : (
          <Square style={{ width: "11px", height: "11px", fill: "#1a1a1a", stroke: "#1a1a1a" }} />
        )}
      </button>

      <style>{`
        @keyframes vttPulse {
          0%, 100% { opacity: 0.35; transform: scale(1); }
          50% { opacity: 1; transform: scale(1.15); }
        }
        @keyframes vttExpand {
          from { width: 32px; opacity: 0; }
          to { width: 320px; opacity: 1; }
        }
        @keyframes vttBar {
          0%, 100% { transform: scaleY(0.35); }
          50% { transform: scaleY(1); }
        }
      `}</style>
    </div>
  );
}

function Check() {
  // Inline tiny SVG check — avoids a fresh lucide import for a 300ms animation.
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#0a0a0a" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

// Faux waveform — 6 vertical bars, each pulsing on its own offset rhythm with
// a faintly random base height. Looks alive without needing AudioContext.
// The randomization runs once at mount; the actual animation is CSS so the
// component doesn't have to re-render constantly while recording.
function Waveform() {
  const baseHeights = useRef(
    Array.from({ length: WAVEFORM_BARS }, () => 8 + Math.round(Math.random() * 10)),
  );
  return (
    <div
      style={{
        display: "flex", alignItems: "center", gap: "2px",
        height: "20px", flexShrink: 0,
      }}
      aria-hidden="true"
    >
      {baseHeights.current.map((h, i) => (
        <span
          key={i}
          style={{
            display: "block",
            width: "2px",
            height: `${h}px`,
            background: "linear-gradient(180deg, #f0d063 0%, #d4af37 100%)",
            borderRadius: "1px",
            transformOrigin: "center",
            animation: `vttBar ${0.5 + (i % 3) * 0.18}s ease-in-out ${i * 0.08}s infinite`,
          }}
        />
      ))}
    </div>
  );
}

function idleButtonStyle(disabled) {
  return {
    display: "flex", alignItems: "center", justifyContent: "center",
    width: "26px", height: "26px",
    padding: 0, borderRadius: "0.3rem",
    border: "none", background: "transparent",
    color: disabled ? "hsl(var(--muted-foreground))" : "hsl(var(--foreground))",
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.5 : 1,
    transition: "transform 150ms ease, background 150ms ease",
  };
}
