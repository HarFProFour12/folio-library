const vendor = file => new URL('./vendor/'+file,import.meta.url).href;
const scripts = new Map();
function load(url) {
  if (!scripts.has(url)) {
    scripts.set(url, new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = url;
      const cleanup = () => clearTimeout(timer);
      const timer = setTimeout(() => {
        script.remove();
        reject(new Error('The camera library could not load. Try again online.'));
      }, 20000);
      script.onload = () => { cleanup(); resolve(); };
      script.onerror = () => { cleanup(); reject(new Error('The camera library could not load. Enter details manually.')); };
      document.head.append(script);
    }).catch(error => {
      scripts.delete(url);
      throw error;
    }));
  }
  return scripts.get(url);
}

async function photo(file, size, quality) {
  if (file.size > 35 * 1024 * 1024) throw new Error('Choose an image under 35 MB.');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1,size / Math.max(image.naturalWidth,image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1,Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1,Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d',{alpha:false});
    context.fillStyle = '#fff';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas.toDataURL('image/jpeg',quality);
  } catch {
    throw new Error('This photo could not be read. Try a JPEG or take a new photo.');
  } finally {
    URL.revokeObjectURL(url);
  }
}
export const coverImage = file => photo(file,480,.72);
export const profileImage = file => photo(file,128,.72);
export async function aiCoverImage(file) {
  const image = await photo(file,1100,.84);
  return image.length <= 500000 ? image : photo(file,800,.72);
}

export async function recognize(file, language, progress) {
  const source = await photo(file,1700,.9);
  await load(vendor('tesseract.min.js'));
  const worker = await window.Tesseract.createWorker(language,1,{
    workerPath: vendor('worker.min.js'),
    workerBlobURL: false,
    corePath: vendor(''),
    langPath: vendor(''),
    logger: info => {
      if (info.status === 'recognizing text') progress('Reading cover… {percent}%',{percent:Math.round(info.progress*100)});
    }
  });
  try {
    const {data} = await worker.recognize(source);
    return data.text.trim();
  } finally {
    await worker.terminate();
  }
}

export async function barcode(file) {
  const source = await photo(file,1700,.92);
  await load(vendor('zxing-browser.min.js'));
  let result;
  try {
    result = await new window.ZXingBrowser.BrowserMultiFormatReader().decodeFromImageUrl(source);
  } catch {
    throw new Error('No barcode found. Photograph one label in good light or type the code.');
  }
  const code = result.getText().trim().toUpperCase();
  if (!/^B\d{4,}$/.test(code)) throw new Error('The barcode must contain a Folio copy code such as B0001.');
  return code;
}
