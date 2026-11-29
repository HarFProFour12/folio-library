import {copyFile, mkdir} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

// Only these files may be served from node_modules.
export const vendorAssets = new Map([
  ['tesseract.min.js','tesseract.js/dist/tesseract.min.js'],
  ['tesseract.min.js.LICENSE.txt','tesseract.js/dist/tesseract.min.js.LICENSE.txt'],
  ['worker.min.js','tesseract.js/dist/worker.min.js'],
  ['worker.min.js.LICENSE.txt','tesseract.js/dist/worker.min.js.LICENSE.txt'],
  ['tesseract-core-lstm.wasm.js','tesseract.js-core/tesseract-core-lstm.wasm.js'],
  ['tesseract-core-simd-lstm.wasm.js','tesseract.js-core/tesseract-core-simd-lstm.wasm.js'],
  ['tesseract-core.LICENSE.txt','tesseract.js-core/LICENSE'],
  ['qrcode-generator.js','qrcode-generator/dist/qrcode.mjs'],
  ['zxing-browser.min.js','@zxing/browser/umd/zxing-browser.min.js'],
  ['zxing-browser.LICENSE.txt','@zxing/browser/LICENSE'],
  ['zxing-library.LICENSE.txt','@zxing/library/LICENSE'],
  ['eng.traineddata.gz','@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'],
  ['ell.traineddata.gz','@tesseract.js-data/ell/4.0.0_best_int/ell.traineddata.gz']
].map(([name,source]) => [name,new URL('../node_modules/'+source,import.meta.url)]));

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const directory = new URL('../frontend/vendor/',import.meta.url);
  await mkdir(directory,{recursive:true});
  await Promise.all([...vendorAssets].map(([name,source]) => copyFile(source,new URL(name,directory))));
}
