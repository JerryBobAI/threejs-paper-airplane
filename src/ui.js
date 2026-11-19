// 轻量 UI：折法选择、进度轨、上传、状态文案
import { RECIPES } from './paper/engine.js';

export function createUI({ onFold, onSeek, onSeekStart, onUpload, onFit, onRetrieve, onRefly, onRecipe }) {
  const $ = (id) => document.getElementById(id);
  const dock = $('dock');
  const foldBtn = $('foldBtn');
  const fileInput = $('file');
  const uploadBtn = $('uploadBtn');
  const fitBtn = $('fitBtn');
  const rail = $('rail');
  const hints = $('hint');
  const ticksEl = $('ticks');
  const recipeBtns = [...document.querySelectorAll('#styles button')];
  const away = $('away');
  const retrieveBtn = $('retrieveBtn');
  const reflyBtn = $('reflyBtn');
  const toastEl = $('toast');
  const loader = $('loader');

  let state = 'photo';
  let fit = 'cover';
  let tickEls = [...ticksEl.querySelectorAll('span')];
  let toastTimer = 0;
  // 手机上「左键/右键/滚轮」这套说辞不成立，提示语换成手势版
  const touchFirst =
    window.matchMedia('(pointer: coarse)').matches ||
    (navigator.maxTouchPoints > 0 && window.innerWidth <= 820);

  const setRailFill = (p) => {
    rail.style.setProperty('--fill', `${(p * 100).toFixed(2)}%`);
  };

  const markTicks = (p) => {
    const R = RECIPES[currentRecipe] || RECIPES.dart;
    tickEls.forEach((el, i) => el.classList.toggle('on', p + 1e-6 >= (R.stages[i]?.end ?? 1)));
  };

  const setProgress = (p) => {
    rail.value = String(Math.round(p * 1000));
    setRailFill(p);
    markTicks(p);
  };

  let currentRecipe = 'dart';
  const setRecipe = (id) => {
    currentRecipe = id;
    const R = RECIPES[id] || RECIPES.dart;
    ticksEl.textContent = '';
    for (const s of R.stages) {
      const sp = document.createElement('span');
      sp.textContent = s.label;
      ticksEl.append(sp);
    }
    tickEls = [...ticksEl.children];
    recipeBtns.forEach((b) => b.setAttribute('aria-pressed', b.dataset.recipe === id ? 'true' : 'false'));
    const active = recipeBtns.find((b) => b.dataset.recipe === id);
    if (active && R.desc) active.title = R.desc;
    setProgress(Number(rail.value) / 1000);
  };

  const stateHints = (next) => {
    const isPhoto = next === 'photo';
    const isFolding = next === 'folding';
    const isReady = next === 'ready';
    const isFlying = next === 'flying';
    const isAway = next === 'away';
    if (isPhoto) hints.textContent = '选一种折法，拖滑杆逐折查看，或按「折成飞机」。';
    else if (isFolding) hints.textContent = '沿着折痕，一点一点。';
    else if (isReady)
      hints.textContent = touchFirst
        ? '点一下纸飞机放飞 · 单指拖拽环视 · 双指捏合缩放'
        : '点一下纸飞机放飞 · 拖拽环视 · 滚轮缩放';
    else if (isFlying) hints.textContent = '它飞出去了。';
    else if (isAway) hints.textContent = '窗外的那一小点，是它。';
  };

  const setState = (next) => {
    state = next;
    const isFolding = state === 'folding';
    const isFlying = state === 'flying';
    const isPhoto = state === 'photo';
    const isReady = state === 'ready';
    const isAway = state === 'away';

    foldBtn.hidden = isFlying || isAway;
    foldBtn.disabled = isFolding;
    foldBtn.textContent = isPhoto ? '折成飞机' : '重新折一遍';
    foldBtn.classList.toggle('primary', isPhoto || isReady);

    uploadBtn.classList.toggle('disabled', isFolding || isFlying);
    fitBtn.disabled = isFolding || isFlying;
    rail.disabled = isFlying;
    recipeBtns.forEach((b) => {
      b.disabled = isFolding || isFlying;
    });

    away.classList.toggle('show', isAway);
    dock.classList.toggle('hidden', isFlying);

    stateHints(next);
  };

  const toast = (msg, ms = 2200) => {
    clearTimeout(toastTimer);
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  };

  const setFit = (mode) => {
    fit = mode;
    fitBtn.setAttribute('aria-pressed', mode === 'cover' ? 'true' : 'false');
    fitBtn.textContent = mode === 'cover' ? '铺满纸面' : '完整显示';
  };

  const ready = () => {
    loader.classList.add('done');
    setTimeout(() => loader.remove(), 700);
  };

  foldBtn.addEventListener('click', () => onFold());
  rail.addEventListener('pointerdown', () => onSeekStart?.());
  rail.addEventListener('input', () => {
    const p = Number(rail.value) / 1000;
    setRailFill(p);
    markTicks(p);
    onSeek(p);
  });

  for (const b of recipeBtns) {
    b.addEventListener('click', () => onRecipe?.(b.dataset.recipe));
  }

  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) onUpload(f);
    fileInput.value = '';
  });

  fitBtn.addEventListener('click', () => {
    const next = fit === 'cover' ? 'contain' : 'cover';
    setFit(next);
    onFit(next);
  });

  retrieveBtn.addEventListener('click', () => onRetrieve());
  reflyBtn.addEventListener('click', () => onRefly());

  return {
    setState,
    setProgress,
    setRecipe,
    toast,
    setFit,
    ready,
    setLoading(busy) {
      foldBtn.disabled = busy;
      uploadBtn.classList.toggle('disabled', busy);
    },
    getState: () => state,
  };
}
