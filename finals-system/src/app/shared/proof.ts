// Supporting photo for an Excused or Late attendance record.
//
// The project has no Firebase Storage (Spark plan), so the teacher's photo is
// shrunk in the browser to a small JPEG and kept in its own private document,
// attendanceProofs/{attendanceId} — the same ID as the attendance record it
// belongs to, so it can never be attached to another student or date. Only the
// subject's assigned teacher and administrators can read it (firestore.rules).
// The attendance record itself only gets proofFileName, so nothing about
// attendance status, counting or corrections changes.

export const PROOF_STATUSES = ['Excused', 'Late'];

export const PROOF_ACCEPT = 'image/jpeg,image/png,.jpg,.jpeg,.png';

// Largest photo a teacher can pick (before shrinking).
export const PROOF_MAX_INPUT_BYTES = 10 * 1024 * 1024;

// Stored image stays well under Firestore's 1 MB document limit.
const MAX_DATA_URL_CHARS = 700_000;

export interface ProofDraft {
  fileName: string;
  dataUrl: string;
  width: number;
  height: number;
}

export interface ProofView {
  title: string;
  subtitle: string;
  fileName: string;
  dataUrl: string;
  loading: boolean;
  error: string;
}

export function proofCheck(file: File): string {
  const okType = /^image\/(jpeg|png)$/.test(file.type) || /\.(jpe?g|png)$/i.test(file.name);
  if (!okType) return 'Only JPG, JPEG or PNG images can be attached.';
  if (file.size > PROOF_MAX_INPUT_BYTES) return 'The image is larger than 10 MB. Choose a smaller photo.';
  return '';
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unreadable')); };
    img.src = url;
  });
}

// Shrinks the photo (longest side ≤ 1400 px, then smaller if needed) to JPEG.
export async function compressProof(file: File): Promise<ProofDraft> {

  const img = await loadImage(file);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('unreadable');

  for (const [side, quality] of [[1400, 0.75], [1100, 0.65], [850, 0.6], [650, 0.55]] as const) {
    const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrl.length <= MAX_DATA_URL_CHARS) {
      return { fileName: file.name, dataUrl, width: canvas.width, height: canvas.height };
    }
  }

  throw new Error('too-large');

}
