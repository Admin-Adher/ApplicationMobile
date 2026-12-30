// Serialized into the isolated print page by Puppeteer. Keep this function
// self-contained. Only a boolean ever returns to the server.
export type ExpectedEvidence = { src: string; marks: number };
export async function checkPdfEvidence({expected, timeout}: { expected: ExpectedEvidence[]; timeout: number }) {
  const images = Array.from(document.images);
  if (images.length !== expected.length) return false;
  const keys: string[] = [];
  let timer: number | undefined;
  try {
    for (const [i, image] of images.entries()) {
      if (image.dataset.btPhoto !== String(i + 1) || image.src !== expected[i].src ||
          !image.src.startsWith('data:image/jpeg;base64,') || !image.parentElement) return false;
      const marks = Array.from(image.parentElement.querySelectorAll('[data-bt-mark]'));
      if (marks.length !== expected[i].marks) return false;
      for (const [j, mark] of marks.entries()) {
        const key = String(i + 1) + '-' + String(j + 1);
        if (mark.getAttribute('data-bt-mark') !== key) return false;
        keys.push(key);
      }
    }
    const labels = Array.from(document.querySelectorAll('[data-bt-label]'));
    if (keys.length !== labels.length || labels.some((node, i) => node.getAttribute('data-bt-label') !== keys[i])) return false;
    const decoded = await Promise.race([
      Promise.all(images.map(image => image.decode())).then(() => true),
      new Promise<boolean>(resolve => { timer = window.setTimeout(() => resolve(false), timeout); }),
    ]);
    return decoded && images.every(image => {
      const box = image.getBoundingClientRect();
      return image.complete && image.naturalWidth > 0 && image.naturalHeight > 0 && box.width > 0 && box.height > 0;
    });
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}
