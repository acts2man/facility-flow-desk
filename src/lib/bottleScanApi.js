// Bottle scan: send one shrunk photo to read-bottle-label and get the printed values back. Nothing is stored by the function and
// the photo is not uploaded anywhere. Writing the confirmed values goes through the normal Medication update (supply boxes only).
import { supabase } from "@/lib/supabaseClient";
import { shrinkImage } from "@/lib/photoShrink";

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(new Error("read_failed"));
    r.readAsDataURL(blob);
  });
}

/** Resolves { ok:true, read } or { ok:false, reason }. */
export async function readBottle(residentId, file) {
  if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) return { ok: false, reason: "unsupported_file" };
  let body = file;
  let mime = file.type;
  try {
    body = await shrinkImage(file);
    mime = "image/jpeg";
  } catch {
    return { ok: false, reason: "file_too_large" };
  }
  const { data, error } = await supabase.functions.invoke("read-bottle-label", {
    body: { resident_id: residentId, media_type: mime, image_base64: await toBase64(body) },
  });
  if (error) {
    try {
      const j = await error.context?.json?.();
      if (j?.reason) return { ok: false, reason: j.reason };
    } catch { /* fall through */ }
    return { ok: false, reason: "unexpected" };
  }
  return data?.ok ? { ok: true, read: data.read } : { ok: false, reason: data?.reason || "unexpected" };
}

/** True only when the owner has switched bottle scanning on (database rule). Any error means off: the button stays hidden. */
export async function bottleScanEnabled() {
  const { data, error } = await supabase.rpc("bottle_scan_enabled");
  return !error && data === true;
}
