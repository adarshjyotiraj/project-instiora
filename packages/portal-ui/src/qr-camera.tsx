import { qrScanSchema } from "@instiora/shared";
import jsQR from "jsqr";
import { useEffect, useRef, useState } from "react";
import { ScanLine } from "lucide-react";

function cameraError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      return "Camera permission was denied. Allow camera access in your browser and try again.";
    }
    if (error.name === "NotFoundError") return "No camera was found. Connect a camera and try again.";
    if (error.name === "NotReadableError") return "The camera is unavailable. Close other apps using it and try again.";
  }
  return "Could not open the camera. Try again.";
}

export default function CameraScanner({ onDecode, onError }: {
  onDecode: (token: string) => void;
  onError: (message: string) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    let stopped = false;

    function stop() {
      stopped = true;
      window.clearInterval(timer);
      stream?.getTracks().forEach((track) => track.stop());
      if (video && video.srcObject === stream) video.srcObject = null;
    }

    function fail(message: string) {
      if (stopped) return;
      stop();
      onError(message);
    }

    async function start(preview: HTMLVideoElement) {
      if (!navigator.mediaDevices?.getUserMedia) {
        fail("Camera access requires a supported browser and a secure connection.");
        return;
      }
      const canvas = document.createElement("canvas");
      const frame = canvas.getContext("2d", { willReadFrequently: true });
      if (!frame) {
        fail("The attendance scanner is unavailable in this browser.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        if (stopped) {
          stop();
          return;
        }
        stream.getVideoTracks().forEach((track) => track.addEventListener("ended", () => fail("The camera disconnected. Try again."), { once: true }));
        preview.srcObject = stream;
        await preview.play();
        if (stopped) return;
        setReady(true);
        timer = window.setInterval(() => {
          if (preview.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || preview.videoWidth === 0 || preview.videoHeight === 0) return;
          try {
            const scale = Math.min(1, 960 / Math.max(preview.videoWidth, preview.videoHeight));
            canvas.width = Math.round(preview.videoWidth * scale);
            canvas.height = Math.round(preview.videoHeight * scale);
            frame.drawImage(preview, 0, 0, canvas.width, canvas.height);
            const { data, width, height } = frame.getImageData(0, 0, canvas.width, canvas.height);
            const decoded = jsQR(data, width, height, { inversionAttempts: "dontInvert" });
            if (!decoded) return;
            const result = qrScanSchema.safeParse({ token: decoded.data });
            if (!result.success) {
              fail("This is not an attendance code. Scan the code on your teacher’s screen.");
              return;
            }
            stop();
            onDecode(result.data.token);
          } catch {
            fail("The camera image could not be read. Try scanning again.");
          }
        }, 175);
      } catch (error) {
        fail(cameraError(error));
      }
    }

    void start(video);
    return stop;
  }, [onDecode, onError]);

  return (
    <div className="student-qr-camera" data-ready={ready}>
      <div className="student-qr-camera-status" role="status">
        {!ready && <span className="student-qr-symbol" aria-hidden="true"><ScanLine /></span>}
        {ready ? "Center the attendance code in the camera preview." : "Waiting for camera access…"}
      </div>
      <video ref={videoRef} autoPlay playsInline muted aria-label="Camera preview"
        hidden={!ready} />
    </div>
  );
}
