import { validateBlob, MAX_FILE_BYTES } from './validation.js';
import { isNative, saveOriginal, printDocumentPdf } from './native.js';
import { openViewer } from './viewers.js';

const pdfMergeFormats = new Set(['pdf', 'png', 'jpg', 'jpeg']);
const mergeExtension = file => file.name.split('.').pop().toLowerCase();

export async function mergeIntoPdf(files, { onProgress = () => {} } = {}) {
  if (files.length < 2) throw new Error('Выберите хотя бы два файла.');
  if (files.reduce((sum, file) => sum + file.size, 0) >= MAX_FILE_BYTES) {
    throw new Error('Общий размер исходных файлов должен быть меньше 500 МБ.');
  }
  const { PDFDocument } = await import('./vendor/pdf-lib.js');
  const result = await PDFDocument.create();
  for (const [index, file] of files.entries()) {
    try {
      const ext = mergeExtension(file);
      if (!pdfMergeFormats.has(ext)) throw new Error('Поддерживаются PDF, JPG и PNG.');
      await validateBlob(file);
      onProgress(index + 1, files.length);
      const pdf = ext === 'pdf' ? file : await convertImage(file, 'pdf');
      const source = await PDFDocument.load(await pdf.arrayBuffer());
      for (const page of await result.copyPages(source, source.getPageIndices())) result.addPage(page);
    } catch (error) {
      throw new Error(file.name + ': ' + error.message, { cause: error });
    }
  }
  if (!result.getPageCount()) throw new Error('В исходных PDF нет страниц.');
  return new Blob([await result.save({ addDefaultPage: false })], { type: 'application/pdf' });
}

function initPdfMerge(notify) {
  const dialog = document.createElement('dialog');
  dialog.id = 'pdf-merge-dialog';
  dialog.setAttribute('aria-labelledby', 'pdf-merge-title');
  const title = document.createElement('h2');
  title.id = 'pdf-merge-title';
  title.textContent = 'Объединить в PDF';
  const hint = document.createElement('p');
  hint.textContent = 'Добавьте PDF, JPG или PNG. Каждая картинка станет отдельной страницей. Стрелками измените порядок.';
  const input = document.createElement('input');
  input.type = 'file'; input.multiple = true; input.hidden = true;
  input.accept = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';
  const list = document.createElement('ol');
  list.style.cssText = 'max-height:35vh;overflow:auto;overflow-wrap:anywhere';
  const message = document.createElement('p');
  message.setAttribute('role', 'status');
  const actions = document.createElement('div');
  actions.className = 'dialog-actions';
  function button(label, action) {
    const item = document.createElement('button');
    item.type = 'button'; item.textContent = label; item.onclick = action;
    return item;
  }
  let files = [], busy = false;
  const add = button('Добавить файлы', () => input.click());
  const close = button('Закрыть', () => dialog.close());
  const save = button('Сохранить один PDF', async () => {
    if (busy || files.length < 2) return;
    busy = true; render();
    try {
      const output = await mergeIntoPdf(files, { onProgress: (i, n) => {
        message.textContent = 'Обработка файлов: ' + i + ' из ' + n;
      } });
      if (await exportConverted(output, 'объединённый.pdf')) {
        notify('PDF сохранён.');
        dialog.close();
      } else message.textContent = 'Сохранение отменено.';
    } catch (error) { message.textContent = error.message; }
    finally { busy = false; render(); }
  });
  function render() {
    list.replaceChildren();
    for (const [i, file] of files.entries()) {
      const row = document.createElement('li');
      row.append(document.createTextNode(file.name + ' '));
      for (const [label, delta] of [['↑', -1], ['↓', 1]]) {
        const control = button(label, () => {
          [files[i], files[i + delta]] = [files[i + delta], files[i]];
          render();
          list.children[i + delta]?.querySelector('button:not([disabled])')?.focus();
        });
        control.setAttribute('aria-label', (delta < 0 ? 'Выше: ' : 'Ниже: ') + file.name);
        control.disabled = busy || i + delta < 0 || i + delta >= files.length;
        row.append(control);
      }
      const remove = button('Убрать', () => { files.splice(i, 1); render(); });
      remove.setAttribute('aria-label', 'Убрать: ' + file.name); remove.disabled = busy;
      row.append(remove); list.append(row);
    }
    add.disabled = close.disabled = busy;
    save.disabled = busy || files.length < 2;
  }
  input.onchange = () => {
    files.push(...Array.from(input.files));
    input.value = ''; message.textContent = ''; render();
  };
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { files = []; message.textContent = ''; render(); });
  actions.append(add, close, save);
  dialog.append(title, hint, input, list, message, actions);
  const anchors = [...document.querySelectorAll('.open-button')];
  if (!anchors.length) return;
  document.body.append(dialog);
  for (const anchor of anchors) {
    const trigger = button('Объединить в PDF', () => {
      if (!dialog.open) { render(); dialog.showModal(); }
    });
    trigger.className = 'pdf-merge-trigger';
    anchor.after(trigger);
  }
}

export const conversionTargets = ext => ({ jpg: ['pdf', 'png'], jpeg: ['pdf', 'png'], png: ['jpg', 'pdf'], docx: ['pdf'], ogg: ['wav'], pdf: ['xlsx','csv'] }[ext] || []);
export async function convertImage(file, target) {
  if (!['jpg', 'png', 'pdf'].includes(target)) throw new Error('Неподдерживаемый формат конвертации.');
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }), canvas = document.createElement('canvas');
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 80000000) throw new Error('Изображение слишком большое для конвертации (максимум 80 Мп).');
    canvas.width = bitmap.width; canvas.height = bitmap.height; const ctx = canvas.getContext('2d');
    if (target !== 'png') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    ctx.drawImage(bitmap, 0, 0);
    const encoded = await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Не удалось преобразовать изображение.')), target === 'png' ? 'image/png' : 'image/jpeg', .95));
    if (target !== 'pdf') return encoded;
    const { PDFDocument } = await import('./vendor/pdf-lib.js'), doc = await PDFDocument.create(), image = await doc.embedJpg(await encoded.arrayBuffer());
    const scale = Math.min(1, 14400 / Math.max(canvas.width, canvas.height)), width = canvas.width * scale, height = canvas.height * scale;
    const page = doc.addPage([width, height]); page.drawImage(image, { x: 0, y: 0, width, height });
    return new Blob([await doc.save()], { type: 'application/pdf' });
  } finally { bitmap.close(); canvas.width = canvas.height = 1; }
}
async function convertDocx(file, name) {
  const root = document.createElement('div'), controller = new AbortController(); root.className = 'conversion-render'; document.body.append(root);
  try { const viewer = await openViewer(file, root, { ext: 'docx', signal: controller.signal, viewMode: 'scroll' }); return await printDocumentPdf(await viewer.printHTML(), name); }
  finally { controller.abort(); root.remove(); }
}
async function exportConverted(blob, name) {
  if (blob.size >= MAX_FILE_BYTES) throw new Error('Результат должен быть меньше 500 МБ.');
  const file = new File([blob], name, { type: blob.type }); await validateBlob(file);
  if (isNative) return saveOriginal({ name, blob: file, size: file.size });
  const url = URL.createObjectURL(file), a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000); return true;
}
export function initConversion({ getRecord, getEditor, notify }) {
  initPdfMerge(notify);
  let busy = false;
  const menus = ['edit-file', 'focus-edit'].map(id => {
    const anchor = document.getElementById(id); if (!anchor) return null;
    const wrapper = document.createElement('div'), button = document.createElement('button'), list = document.createElement('div');
    wrapper.className = 'conversion-menu'; button.type = 'button'; button.textContent = 'Конвертировать ▾'; button.setAttribute('aria-haspopup', 'menu'); button.setAttribute('aria-expanded', 'false');
    list.className = 'conversion-options'; list.setAttribute('role', 'menu'); list.hidden = true; list.id = id + '-conversion-options'; button.setAttribute('aria-controls', list.id);
    wrapper.append(button, list); anchor.after(wrapper);
    function close() { list.hidden = true; button.setAttribute('aria-expanded', 'false'); }
    function show() { if (button.disabled || wrapper.hidden) return; list.hidden = false; list.style.transform = ''; button.setAttribute('aria-expanded', 'true'); const r = list.getBoundingClientRect(), width = document.documentElement.clientWidth || innerWidth; const shift = r.left < 8 ? 8 - r.left : r.right > width - 8 ? width - 8 - r.right : 0; list.style.transform = `translateX(${shift}px)`; }
    button.onclick = () => list.hidden ? show() : close();
    wrapper.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') show(); });
    wrapper.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse' && !wrapper.contains(document.activeElement)) close(); });
    wrapper.addEventListener('focusout', event => { if (!wrapper.contains(event.relatedTarget)) close(); });
    wrapper.addEventListener('keydown', event => { if (event.key === 'Escape' && !list.hidden) { event.preventDefault(); event.stopPropagation(); close(); button.focus(); } if (event.key === 'ArrowDown') { event.preventDefault(); show(); list.querySelector('button')?.focus(); } });
    document.addEventListener('pointerdown', event => { if (!wrapper.contains(event.target)) close(); });
    return { wrapper, button, list, close, ext: null };
  }).filter(Boolean);
  async function convert(target) {
    const record = getRecord(), session = getEditor(); if (busy || session?.busy || !record || !conversionTargets(record.ext).includes(target)) return;
    busy = true; sync(); menus.forEach(menu => menu.close()); session?.setBusy(true);
    try {
      const blob = session ? new File([await session.export()], record.name) : record.blob;
      const name = record.name.replace(/\.[^.]+$/, '') + '.' + target;
      notify('Конвертация…');
      const pdf = record.ext === 'pdf' ? await (await import('./pdf-conversion.js')).convertPdf(blob,target,{onProgress:(page,total) => notify(`Конвертация PDF: страница ${page} из ${total}…`)}) : null;
      const result = pdf ? pdf.blob : record.ext === 'ogg' ? await (await import('./audio-conversion.js')).convertOggToWav(blob) : record.ext === 'docx' ? await convertDocx(blob, name) : await convertImage(blob, target);
      if (result) { const saved = await exportConverted(result, name); notify(saved ? 'Готово: ' + name+(pdf?.warning ? ' · '+pdf.warning : '') : 'Сохранение отменено.'); }
      else notify('В окне печати выберите «Сохранить как PDF».');
    } catch (error) { notify(error.message || 'Ошибка конвертации.', true); }
    finally { session?.setBusy(false); busy = false; sync(); }
  }
  function sync() {
    const record = getRecord(), targets = conversionTargets(record?.ext);
    for (const menu of menus) {
      menu.wrapper.hidden = !targets.length; menu.button.disabled = busy || !!getEditor()?.busy;
      if (menu.ext !== record?.ext) { menu.ext = record?.ext; menu.close(); menu.list.replaceChildren(); for (const target of targets) { const item = document.createElement('button'); item.type = 'button'; item.setAttribute('role', 'menuitem'); item.textContent = target==='xlsx' ? 'В Excel (.xlsx)' : 'В ' + target.toUpperCase(); item.onclick = () => void convert(target); menu.list.append(item); } }
    }
  }
  return { sync, get busy() { return busy; } };
}
