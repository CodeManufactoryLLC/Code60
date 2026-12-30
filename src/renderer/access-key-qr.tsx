import { Scan } from "@carbon/icons-react";
import jsQR from "jsqr";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useRef, useState } from "react";
import { Button } from "./carbon/button.js";
import { Modal } from "./modal.js";

// This is a plain-text credential, never part of a link or a sign-in redirect.
const prefix = "Code60 access key ";
const scanWindowMs = 60_000;

export function keyFromQR(text: string) {
  if (!text.startsWith(prefix)) return null;
  const key = text.slice(prefix.length);
  return /^[a-f0-9]{32}$/.test(key) ? key : null;
}

export function AccessKeyQR({ code, disabled }: { code: string; disabled: boolean }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const close = () => setVisible(false);
    const expire = setTimeout(close, scanWindowMs);
    document.addEventListener("visibilitychange", close);
    window.addEventListener("pagehide", close);
    return () => {
      clearTimeout(expire);
      document.removeEventListener("visibilitychange", close);
      window.removeEventListener("pagehide", close);
    };
  }, [visible]);
  return (
    <>
      <Button className="small" disabled={disabled} onClick={() => setVisible(true)}>
        <Scan /> Show key QR
      </Button>
      {visible && (
        <Modal
          title="Scan the access key"
          size="sm"
          busy={false}
          onClose={() => setVisible(false)}
          footer={
            <Button variant="secondary" onClick={() => setVisible(false)}>
              Hide key
            </Button>
          }
        >
          <p>
            On your phone, choose <strong>Scan access key</strong> after you enter the email PIN.
            Point the camera here.
          </p>
          <QRCodeSVG
            className="access-key-qr"
            value={prefix + code}
            size={246}
            marginSize={4}
            level="M"
            title="One-time access key QR code"
          />
          <p>Keep this code private. It hides after one minute.</p>
        </Modal>
      )}
    </>
  );
}

type ScannerProps = { onKey(key: string): void; onCancel(message?: string): void };

export function startKeyCamera(
  video: HTMLVideoElement,
  handlers: ScannerProps & { setHint(text: string): void },
) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  let closed = false;
  let stream: MediaStream | undefined;
  let frame: ReturnType<typeof setTimeout>;
  const stop = () => {
    if (closed) return;
    closed = true;
    clearTimeout(frame);
    clearTimeout(deadline);
    for (const track of stream?.getTracks() ?? []) track.stop();
    video.srcObject = null;
    canvas.width = 0;
  };
  const cancel = () => {
    if (closed) return;
    stop();
    handlers.onCancel();
  };
  const fail = () => {
    if (closed) return;
    stop();
    handlers.onCancel("Could not use the camera. Allow camera access or enter the key.");
  };
  const deadline = setTimeout(() => {
    stop();
    handlers.onCancel("Scan timed out. Try again or enter the key.");
  }, scanWindowMs);
  const scan = () => {
    if (closed) return;
    try {
      const { videoWidth: w, videoHeight: h } = video;
      if (w && h && context && video.readyState >= 2) {
        // Only decode the square shown in the preview. Frames stay on this device.
        const edge = Math.min(w, h);
        const size = Math.min(640, edge);
        canvas.width = canvas.height = size;
        context.drawImage(video, (w - edge) / 2, (h - edge) / 2, edge, edge, 0, 0, size, size);
        const qr = jsQR.default(context.getImageData(0, 0, size, size).data, size, size, {
          inversionAttempts: "dontInvert",
        });
        if (qr) {
          const key = keyFromQR(qr.data);
          if (key) {
            stop();
            handlers.onKey(key);
            return;
          }
          handlers.setHint("That QR code has no access key. Choose Show key QR on Desktop.");
        }
      }
      frame = setTimeout(scan, 200);
    } catch {
      fail();
    }
  };
  const start = async () => {
    if (!context) return fail();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" } },
    });
    if (closed) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    video.srcObject = stream;
    await video.play();
    if (closed) return;
    handlers.setHint("Choose Show key QR on Desktop. Fit the code inside the square.");
    scan();
  };
  document.addEventListener("visibilitychange", cancel);
  window.addEventListener("pagehide", cancel);
  void start().catch(fail);
  return () => {
    document.removeEventListener("visibilitychange", cancel);
    window.removeEventListener("pagehide", cancel);
    stop();
  };
}

function Camera({ onKey, onCancel }: ScannerProps) {
  const preview = useRef<HTMLVideoElement>(null);
  // The callbacks can change when the form rerenders. Keep one stream per scan.
  const handlers = useRef({ onKey, onCancel });
  handlers.current = { onKey, onCancel };
  const [hint, setHint] = useState("Allow camera access to scan the key.");
  useEffect(() => {
    const video = preview.current;
    if (!video) return;
    return startKeyCamera(video, {
      onKey: (key) => handlers.current.onKey(key),
      onCancel: (reason) => handlers.current.onCancel(reason),
      setHint,
    });
  }, []);
  return (
    <div className="key-camera">
      <p role="status">{hint}</p>
      <video ref={preview} muted playsInline aria-label="Camera preview" />
      <Button variant="secondary" onClick={() => onCancel()}>
        Cancel scan
      </Button>
    </div>
  );
}

export function ScanAccessKey({
  onKey,
  onStart,
  disabled,
}: {
  onKey(key: string): void;
  onStart(): void;
  disabled: boolean;
}) {
  const [scanning, setScanning] = useState(false);
  const [message, setMessage] = useState("");
  return scanning && !disabled ? (
    <Camera
      onCancel={(reason) => {
        setScanning(false);
        setMessage(reason ?? "");
      }}
      onKey={(key) => {
        setScanning(false);
        setMessage("");
        onKey(key);
      }}
    />
  ) : (
    <>
      <Button
        variant="secondary"
        className="access-scan"
        disabled={disabled}
        onClick={() => {
          setMessage("");
          onStart();
          setScanning(true);
        }}
      >
        <Scan /> Scan access key
      </Button>
      {message && <p role="status">{message}</p>}
    </>
  );
}
