import { useEffect, useRef, useState } from "react";
import { Mic, MicOff } from "lucide-react";

// Web Speech API mic button used by the care-note composer and incident
// description fields. No dependency — uses the browser-native
// `SpeechRecognition` / `webkitSpeechRecognition` API.
//
// Renders nothing if the browser doesn't support speech recognition, per the
// brief: "If the browser doesn't support it, hide the mic button silently."
//
// Props:
//   onTranscript(text)   called repeatedly with the current transcript chunk.
//                        Parent should append it to its text state.
//   onCommit(text)       optional — called when a final segment is committed.
//   className            optional Tailwind classes for the button shell.

function getSpeechRecognition() {
  if (typeof window === "undefined") return null;
  // Bracket access keeps TS happy — these props aren't in the lib.dom types.
  return window["SpeechRecognition"] || window["webkitSpeechRecognition"] || null;
}

export default function VoiceToTextButton({ onTranscript, onCommit, className = "" }) {
  const SR = getSpeechRecognition();
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef(null);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop?.();
      } catch {
        // noop
      }
    };
  }, []);

  if (!SR) return null;

  const start = () => {
    if (listening) return;
    const rec = new SR();
    rec.lang = "en-US";
    rec.interimResults = true;
    rec.continuous = true;
    rec.onresult = (event) => {
      let interim = "";
      let final = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i];
        if (r.isFinal) final += r[0].transcript;
        else interim += r[0].transcript;
      }
      if (interim) onTranscript?.(interim);
      if (final) {
        onTranscript?.(final);
        onCommit?.(final);
      }
    };
    rec.onerror = () => {
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
    };
    recognitionRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      // Some browsers throw if you call start while already started — ignore.
    }
  };

  const stop = () => {
    try {
      recognitionRef.current?.stop?.();
    } catch {
      // noop
    }
    setListening(false);
  };

  const toggle = () => (listening ? stop() : start());

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={listening ? "Stop dictation" : "Start dictation"}
      aria-pressed={listening}
      className={`h-11 w-11 inline-flex items-center justify-center rounded-md transition-colors ${
        listening
          ? "bg-destructive/15 text-destructive animate-pulse"
          : "bg-muted text-muted-foreground hover:bg-accent"
      } ${className}`}
    >
      {listening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
    </button>
  );
}
