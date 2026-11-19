// 轻量 UI：进度轨、上传、蓄力条、状态文案
const STAGE_TICKS = [0.22, 0.4, 0.62, 0.8, 1.0];

export function createUI({ onFold, onSeek, onSeekStart, onUpload, onFit, onRetrieve, onRefly }) {
  const $ = (id) => document.getElementById(id);
  const dock = $('dock');
  const foldBtn = $('foldBtn');
  const fileInput = $('file');
  const uploadBtn = $('uploadBtn');
  const fitBtn = $('fitBtn');
  const rail = $('rail');
  const hints = $('hint');
  const tickEls = [...document.querySelectorAll('#ticks span')];
  const charge = $('charge');
  const chargeFill = $('chargeFill');
  const chargePct = $('chargePct');
  const chargeLabel = charge.querySelector('.label span');
  const away = $('away');
  const retrieveBtn = $('retrieveBtn');
  const reflyBtn = $('reflyBtn');
  const toastEl = $('toast');
  const loader = $('loader');

  let state = 'photo';
  let fit = 'contain';
  let toastTimer = 0;
  // 手机上「左键/右键/滚轮」这套说辞不成立，提示语换成手势版
  const touchFirst =
    window.matchMedia('(pointer: coarse)').matches ||
    (navigator.maxTouchPoints > 0 && window.innerWidth <= 820);

  const setRailFill = (p) => {
    rail.style.setProperty('--fill', `${(p * 100).toFixed(2)}%`);
  };

  const setProgress = (p) => {
    rail.value = String(Math.round(p * 1000));
    setRailFill(p);
    tickEls.forEach((el, i) => el.classList.toggle('on', p + 1e-6 >= STAGE_TICKS[i]));
  };

  const setCharge = (c, aim) => {
    if (c <= 0.001) {
      charge.classList.remove('show');
      setRailFill(Number(rail.value) / 1000);
    } else {
      charge.classList.add('show');
      chargeFill.style.width = `${Math.round(c * 100)}%`;
      const dir = aim < -0.22 ? '← ' : aim > 0.22 ? '→ ' : '';
      chargePct.textContent = `${dir}${Math.round(c * 100)}%`;
      chargeLabel.textContent = c > 0.85 ? 'READY  ·  RELEASE' : 'PULL BACK';
    }
  };

  const setState = (next) => {
    state = next;
    const isPhoto = state === 'photo';
    const isFolding = state === 'folding';
    const isReady = state === 'ready';
    const isFlying = state === 'flying';
    const isAway = state === 'away';

    foldBtn.hidden = isFlying || isAway;
    foldBtn.disabled = isFolding;
    foldBtn.textContent = isPhoto ? '折成飞机' : '重新折一遍';
    foldBtn.classList.toggle('primary', isPhoto || isReady);

    uploadBtn.classList.toggle('disabled', isFolding || isFlying);
    fitBtn.disabled = isFolding || isFlying;
    rail.disabled = isFlying;

    away.classList.toggle('show', isAway);
    dock.classList.toggle('hidden', isFlying);

    if (isPhoto) hints.textContent = '拖动滑杆逐折查看，或按「折成飞机」。';
    else if (isFolding) hints.textContent = '沿着折痕，一点一点。';
    else if (isReady)
      hints.textContent = touchFirst
        ? '拖拽蓄力，松手放飞 · 单指拖拽环视 · 双指捏合缩放'
        : '左键拖拽蓄力，松手放飞 · 右键拖拽环视 · 滚轮缩放';
    else if (isFlying) hints.textContent = '它飞出去了。';
    else if (isAway) hints.textContent = '窗外的那一小点，是它。';

    if (isAway) setCharge(0, 0);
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
    tickEls.forEach((el, i) => el.classList.toggle('on', p + 1e-6 >= STAGE_TICKS[i]));
    onSeek(p);
  });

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
    setCharge,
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
