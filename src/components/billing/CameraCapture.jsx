import React, { useRef, useState, useEffect, useCallback } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Camera, RotateCcw, Check, X, AlertTriangle } from "lucide-react";

/**
 * CameraCapture — opens device camera, shows live preview, captures a frame.
 * On capture, calls onCapture(file) with a File object (image/jpeg).
 */
export default function CameraCapture({ open, onOpenChange, onCapture }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);

  const [captured, setCaptured] = useState(null); // data URL of captured frame
  const [error, setError] = useState(null);
  const [starting, setStarting] = useState(false);

  // Start camera stream when dialog opens
  useEffect(() => {
    if (!open) return;
    setCaptured(null);
    setError(null);
    startCamera();
    return () => stopCamera();
  }, [open]);

  const startCamera = async () => {
    setStarting(true);
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch (err) {
      if (err.name === "NotAllowedError") {
        setError("Camera access was denied. Please allow camera permissions in your browser and try again.");
      } else if (err.name === "NotFoundError") {
        setError("No camera found on this device.");
      } else {
        setError(`Camera error: ${err.message}`);
      }
    } finally {
      setStarting(false);
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
  };

  const capture = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
    setCaptured(dataUrl);
    stopCamera();
  }, []);

  const retake = () => {
    setCaptured(null);
    startCamera();
  };

  const confirmCapture = () => {
    if (!captured) return;
    // Convert data URL → Blob → File
    const byteString = atob(captured.split(",")[1]);
    const ab = new ArrayBuffer(byteString.length);
    const ia = new Uint8Array(ab);
    for (let i = 0; i < byteString.length; i++) ia[i] = byteString.charCodeAt(i);
    const blob = new Blob([ab], { type: "image/jpeg" });
    const file = new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" });
    onCapture(file);
    onOpenChange(false);
  };

  const handleClose = () => {
    stopCamera();
    setCaptured(null);
    setError(null);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-lg p-0 overflow-hidden">
        <DialogHeader className="px-4 pt-4 pb-2">
          <DialogTitle className="flex items-center gap-2 text-base">
            <Camera className="w-4 h-4" /> Take Photo
          </DialogTitle>
        </DialogHeader>

        <div className="px-4 pb-4 space-y-3">
          {/* Camera / Preview area */}
          <div className="relative bg-black rounded-lg overflow-hidden aspect-video flex items-center justify-center">
            {error ? (
              <div className="flex flex-col items-center gap-2 text-white p-6 text-center">
                <AlertTriangle className="w-8 h-8 text-yellow-400" />
                <p className="text-sm">{error}</p>
              </div>
            ) : captured ? (
              <img src={captured} alt="Captured" className="w-full h-full object-contain" />
            ) : (
              <>
                {starting && (
                  <div className="absolute inset-0 flex items-center justify-center z-10">
                    <div className="w-6 h-6 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  </div>
                )}
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                />
              </>
            )}
          </div>

          {/* Hidden canvas for frame capture */}
          <canvas ref={canvasRef} className="hidden" />

          {/* Action buttons */}
          <div className="flex gap-2">
            <Button variant="outline" onClick={handleClose} className="flex-1">
              <X className="w-3.5 h-3.5 mr-1.5" /> Cancel
            </Button>

            {captured ? (
              <>
                <Button variant="outline" onClick={retake} className="flex-1">
                  <RotateCcw className="w-3.5 h-3.5 mr-1.5" /> Retake
                </Button>
                <Button onClick={confirmCapture} className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white">
                  <Check className="w-3.5 h-3.5 mr-1.5" /> Use Photo
                </Button>
              </>
            ) : (
              <Button
                onClick={capture}
                disabled={!!error || starting}
                className="flex-1 bg-primary hover:bg-primary/90"
              >
                <Camera className="w-3.5 h-3.5 mr-1.5" /> Capture
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}