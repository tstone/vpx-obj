import './style.css';
import type { FromWorker, PartInfo, Summary, ToWorker } from './messages';
import { Viewer } from './viewer';

const MM_PER_VPU = 0.53975;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const drop = $<HTMLLabelElement>('drop');
const fileInput = $<HTMLInputElement>('file');
const partsSection = $('parts-section');
const partsList = $<HTMLUListElement>('parts');
const partsTools = $('parts-tools');
const partsFilter = $<HTMLInputElement>('parts-filter');
const partsEmpty = $('parts-empty');
const fileNameLabel = $('file-name');
const settingsSection = $('settings-section');
const trianglesInput = $<HTMLInputElement>('triangles');
const sizeMode = $<HTMLSelectElement>('size-mode');
const sizeValue = $<HTMLInputElement>('size-value');
const turnInput = $<HTMLInputElement>('turn');
const resultSection = $('result-section');
const summaryList = $('summary');
const resultStale = $('result-stale');
/** Convert while the result is missing or out of date, then Download. */
const actionButton = $<HTMLButtonElement>('action');
const status = $('status');
const progress = $('progress');
const progressBar = progress.firstElementChild as HTMLElement;
const viewerHint = $('viewer-hint');

const viewer = new Viewer($('viewer'));
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

let fileName = '';
let parts: PartInfo[] = [];
let obj = '';
let summary: Summary | undefined;
let busy = false;
/** The settings the current OBJ was made with, to tell when it's out of date. */
let convertedWith = '';
/** The settings of the conversion under way; they become `convertedWith` when it's done. */
let pendingSettings = '';
/** The part pointed at, in the list or in the view. */
let hot: number | null = null;

const send = (message: ToWorker, transfer: Transferable[] = []) => worker.postMessage(message, transfer);

worker.onmessage = (event: MessageEvent<FromWorker>) => {
  const message = event.data;
  switch (message.type) {
    case 'progress':
      setStatus(`${message.stage}…`);
      progress.hidden = false;
      progressBar.style.width = `${Math.round(message.fraction * 100)}%`;
      break;
    case 'loaded':
      busy = false;
      parts = message.parts;
      showParts();
      partsSection.hidden = false;
      settingsSection.hidden = false;
      viewer.setParts(message.previews);
      viewerHint.hidden = true;
      progress.hidden = true;
      // with one part there's nothing to choose; with more, let the parts be chosen before the slow part
      if (parts.length === 1) startConvert();
      else {
        setStatus('Choose the parts you want, then Convert.');
        updateAction();
      }
      break;
    case 'converted':
      busy = false;
      obj = message.obj;
      convertedWith = pendingSettings;
      summary = message.summary;
      viewer.setResult(message.positions, message.indices, message.vertexPart, message.transform);
      showSummary(message.summary);
      resultSection.hidden = false;
      progress.hidden = true;
      setStatus('');
      updateAction();
      break;
    case 'error':
      busy = false;
      progress.hidden = true;
      setStatus(message.message, true);
      updateAction();
      break;
  }
};
worker.onerror = (event) => {
  busy = false;
  progress.hidden = true;
  setStatus(`Something went wrong: ${event.message || 'the converter stopped'}. Reload the page to try again.`, true);
  updateAction();
};

// a file can be dropped anywhere on the page
fileInput.addEventListener('change', () => {
  if (fileInput.files?.[0]) void load(fileInput.files[0]);
  fileInput.value = '';
});
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.classList.add('over');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) drop.classList.remove('over');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const file = e.dataTransfer?.files[0];
  if (file) void load(file);
});

async function load(file: File): Promise<void> {
  if (busy) return;
  if (!/\.(stl|3mf)$/i.test(file.name)) {
    setStatus(`${file.name} isn't an STL or 3MF file.`, true);
    return;
  }
  busy = true;
  fileName = file.name;
  obj = '';
  convertedWith = '';
  summary = undefined;
  resultSection.hidden = true;
  partsSection.hidden = true;
  settingsSection.hidden = true;
  viewer.clear();
  parts = [];
  hot = null;
  drop.querySelector('strong')!.textContent = file.name;
  drop.querySelector('span')!.textContent = 'Drop another model, or click to choose one';
  updateAction();
  setStatus('Reading model…');
  const bytes = await file.arrayBuffer();
  send({ type: 'load', name: file.name, bytes }, [bytes]);
}

function showParts(): void {
  fileNameLabel.textContent = `(${parts.length})`;
  const several = parts.length > 1;
  partsTools.hidden = !several;
  partsFilter.hidden = !several;
  partsFilter.value = '';
  partsEmpty.hidden = true;
  hot = null;
  partsList.replaceChildren(
    ...parts.map((p, i) => {
      const li = document.createElement('li');
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = true;
      box.value = String(i);
      box.addEventListener('change', chosenChanged);
      box.addEventListener('focus', () => setHot(i));
      box.addEventListener('blur', () => setHot(null));
      li.addEventListener('mouseenter', () => setHot(i));
      li.addEventListener('mouseleave', () => setHot(null));
      li.dataset.part = String(i);
      li.dataset.search = `${i + 1}. ${p.name}`.toLowerCase();
      const name = document.createElement('span');
      name.className = 'part-name';
      name.textContent = `${i + 1}. ${p.name}`;
      const info = document.createElement('small');
      const vpu = p.sizeMm.map((s) => Math.round(s / MM_PER_VPU)).join(' × ');
      info.textContent = `${p.triangles.toLocaleString()} triangles · ${vpu} VPU`;
      label.append(box, name, info);
      li.append(label);
      return li;
    }),
  );
}

function chosenParts(): number[] {
  return [...partsList.querySelectorAll<HTMLInputElement>('input:checked')].map((b) => Number(b.value));
}

$('parts-all').addEventListener('click', () => setAllParts(true));
$('parts-none').addEventListener('click', () => setAllParts(false));
/** Ticks or unticks the parts the filter shows. */
function setAllParts(on: boolean): void {
  for (const li of partsList.children as HTMLCollectionOf<HTMLLIElement>)
    if (!li.hidden) li.querySelector('input')!.checked = on;
  chosenChanged();
}

partsFilter.addEventListener('input', () => {
  const words = partsFilter.value.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const li of partsList.children as HTMLCollectionOf<HTMLLIElement>) {
    li.hidden = !words.every((w) => li.dataset.search!.includes(w));
    if (!li.hidden) shown++;
  }
  partsEmpty.hidden = shown > 0;
  fileNameLabel.textContent = words.length ? `(${shown} of ${parts.length})` : `(${parts.length})`;
});

function chosenChanged(): void {
  const chosen = new Set(chosenParts());
  viewer.setChosen(parts.map((_, i) => chosen.has(i)));
  settingsChanged();
}

function partRow(part: number): HTMLLIElement | undefined {
  return partsList.children[part] as HTMLLIElement | undefined;
}

/** Highlights a part in the list and in the view. */
function setHot(part: number | null, scroll = false): void {
  if (part === hot) return;
  if (hot !== null) partRow(hot)?.classList.remove('hot');
  hot = part;
  viewer.highlight(part);
  if (part === null) return;
  const row = partRow(part);
  row?.classList.add('hot');
  if (scroll && row && !row.hidden) row.scrollIntoView({ block: 'nearest' });
}

viewer.onHover = (part) => setHot(part, true);
viewer.onClick = (part) => {
  const box = partRow(part)?.querySelector('input');
  if (!box) return;
  box.checked = !box.checked;
  chosenChanged();
};

for (const button of document.querySelectorAll<HTMLButtonElement>('.turn'))
  button.addEventListener('click', () => {
    const turned = ((Number(turnInput.value) || 0) + Number(button.dataset.turn)) % 360;
    turnInput.value = String(turned);
    settingsChanged();
  });

sizeMode.addEventListener('change', () => {
  // start from the current size, so switching modes changes nothing until a number is typed
  if (sizeMode.value === 'scale') sizeValue.value = summary ? String(+summary.scale.toFixed(4)) : '1';
  else if (summary) {
    const axis = { width: 0, depth: 1, height: 2 }[sizeMode.value as 'width' | 'depth' | 'height'];
    sizeValue.value = summary.size[axis].toFixed(1);
  }
  settingsChanged();
});
for (const input of [trianglesInput, sizeValue, turnInput]) {
  input.addEventListener('input', settingsChanged);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !isUpToDate()) startConvert();
  });
}
actionButton.addEventListener('click', () => (isUpToDate() ? download() : startConvert()));

function settingsChanged(): void {
  if (!busy) setStatus(summary && !isUpToDate() ? 'Settings changed: Convert to update the OBJ.' : '');
  updateAction();
}

type ConvertSettings = Extract<ToWorker, { type: 'convert' }>['options'];

/** The conversion the settings ask for, or what's wrong with them. */
function readSettings(): { options: ConvertSettings } | { error: string } {
  const chosen = chosenParts();
  if (chosen.length === 0) return { error: 'Choose at least one part.' };
  const maxTriangles = Number(trianglesInput.value);
  if (!Number.isInteger(maxTriangles) || maxTriangles < 0)
    return { error: 'Triangles must be a whole number, 0 or more.' };
  const size = Number(sizeValue.value);
  if (!(size > 0)) return { error: 'The size must be more than 0.' };
  const turn = Number(turnInput.value) || 0;
  const mode = sizeMode.value;
  return {
    options: {
      parts: chosen,
      maxTriangles,
      ...(mode === 'scale' ? { scale: size } : { fit: { dimension: mode as 'width' | 'depth' | 'height', size } }),
      rotate: [0, 0, turn],
    },
  };
}

/** There's an OBJ, made with the settings as they are now. */
function isUpToDate(): boolean {
  if (!obj) return false;
  const settings = readSettings();
  return 'options' in settings && JSON.stringify(settings.options) === convertedWith;
}

function startConvert(): void {
  const settings = readSettings();
  if ('error' in settings) return setStatus(settings.error, true);
  busy = true;
  pendingSettings = JSON.stringify(settings.options);
  updateAction();
  setStatus('Converting…');
  send({ type: 'convert', options: settings.options });
}

function showSummary(s: Summary): void {
  const [w, d, h] = s.size.map((x) => x.toFixed(1));
  const rows: [string, string][] = [
    ['Size', `${w} wide × ${d} deep × ${h} tall VPU`],
    ['Scale', `${+s.scale.toFixed(4)} × printed size`],
    [
      'Triangles',
      s.triangles < s.sourceTriangles
        ? `${s.triangles.toLocaleString()} of ${s.sourceTriangles.toLocaleString()}`
        : s.triangles.toLocaleString(),
    ],
    [
      'Mesh',
      s.check.closed
        ? `Closed${s.flipped ? ', faces turned outward' : ''}`
        : `Not closed (${s.check.openEdges.toLocaleString()} open edges): may show holes`,
    ],
  ];
  summaryList.replaceChildren(
    ...rows.flatMap(([term, value]) => {
      const dt = document.createElement('dt');
      dt.textContent = term;
      const dd = document.createElement('dd');
      dd.textContent = value;
      return [dt, dd];
    }),
  );
}

function download(): void {
  const url = URL.createObjectURL(new Blob([obj], { type: 'model/obj' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.replace(/\.(stl|3mf)$/i, '') + '.obj';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function updateAction(): void {
  const upToDate = isUpToDate();
  actionButton.hidden = parts.length === 0 && !busy;
  actionButton.disabled = busy;
  actionButton.textContent = busy ? (parts.length ? 'Converting…' : 'Reading…') : upToDate ? 'Download OBJ' : 'Convert';
  resultStale.hidden = !obj || upToDate || busy;
  drop.classList.toggle('disabled', busy);
}

function setStatus(text: string, error = false): void {
  status.textContent = text;
  status.classList.toggle('error', error);
}
