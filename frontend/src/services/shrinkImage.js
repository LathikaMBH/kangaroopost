// KAN-67: a photographed insert paper is shrunk on the phone before it is sent: about 1600 px on the longest side, JPEG,
// about 300 KB. A PDF is sent as it is (up to MAX_PDF). Resolves to a data URL.
const LONGEST = 1600, TARGET = 300 * 1024, MAX_PDF = 3.5 * 1024 * 1024;

const readAsDataURL = file => new Promise((ok, fail) => {
  const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => fail(new Error('Could not open the file')); r.readAsDataURL(file);
});
const loadImage = src => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error('This photo could not be opened')); i.src = src; });

export default async function shrinkImage(file) {
  if (file.type === 'application/pdf') {
    if (file.size > MAX_PDF) throw new Error('The PDF is too big (over 3.5 MB)');
    return readAsDataURL(file);
  }
  if (!file.type.startsWith('image/')) throw new Error('Use a photo or a PDF');
  const img = await loadImage(await readAsDataURL(file));
  const scale = Math.min(1, LONGEST / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  let quality = 0.85, url = canvas.toDataURL('image/jpeg', quality);
  while (url.length * 0.75 > TARGET && quality > 0.45) { quality -= 0.1; url = canvas.toDataURL('image/jpeg', quality); }
  return url;
}
