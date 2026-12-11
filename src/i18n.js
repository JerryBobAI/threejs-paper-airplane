// i18n：?lang=en 切英文 UI。中文是默认态，无参数时这里零变化。
// 文案表 key -> [zh, en]；索引页面静态文案走 index.html 的 data-en 属性 + 行内脚本，
// 这里只管 JS 动态拼出来的字符串。注释面向开发者保持中文。
export const IS_EN = new URLSearchParams(location.search).get('lang') === 'en';

const L = {
  // ---- ui.js 状态提示（photo/folding/ready/flying/away 五态，ready 分触屏/鼠标两版）----
  hintPhoto: ['选一种折法，拖滑杆逐折查看，或按「折成飞机」。', 'Pick a fold, drag the slider to step through it, or press "Fold it".'],
  hintFolding: ['沿着折痕，一点一点。', 'Along the crease, bit by bit.'],
  hintReadyTouch: ['点一下纸飞机放飞 · 单指拖拽环视 · 双指捏合缩放', 'Tap the plane to launch · one-finger drag to orbit · pinch to zoom'],
  hintReadyMouse: ['点一下纸飞机放飞 · 拖拽环视 · 滚轮缩放', 'Click the plane to launch · drag to orbit · scroll to zoom'],
  hintFlying: ['它飞出去了。', "It's away."],
  hintAway: ['它飞远了，融进窗外的绿意里。', 'It flies far, melting into the green outside the window.'],

  // ---- ui.js 按钮态 ----
  foldStart: ['折成飞机', 'Fold it'],
  foldAgain: ['重新折一遍', 'Fold again'],
  fitCover: ['铺满纸面', 'Fill the page'],
  fitContain: ['完整显示', 'Fit the page'],
  soundOn: ['开', 'On'],
  soundOff: ['关', 'Off'],

  // ---- main.js toast / 初始化失败 ----
  toastTooLarge: ['照片太大了，换一张 15MB 以内的。', 'That photo is too large — try one under 15MB.'],
  toastHeic: ['正在读取 HEIC 照片…', 'Decoding the HEIC photo…'],
  toastUnreadable: ['这张图读不出来，换一张试试。', "Couldn't read this image — try another."],
  errTitle: ['这个浏览器暂时开不了这场折叠。', "This browser can't open the folding session right now."],
  errFallback: ['WebGL / 资源加载失败', 'WebGL / resource loading failed'],
};

export const t = (k) => (IS_EN ? L[k][1] : L[k][0]);

// 折叠阶段刻度与折法说明都在 paper/engine.js 的 RECIPES 里（zh 原文），
// 不动引擎数据，这里按 zh 原文反查英文；查不到就原样透出。
// 刻度是滑杆上方 10px 的小标签、五个六个一字排开，英文必须压到一个词，否则互相挤到折行
export const STAGE_EN = {
  '对角': 'Fold',
  '锁鼻': 'Nose',
  '再收角': 'Tuck',
  '合身': 'Body',
  '展翼': 'Wings',
  '折翼尖': 'Tips',
  '收角': 'Tuck',
  '切头': 'Cut',
};

export const DESC_EN = {
  '尖头长身，上反角大，飞得最直': 'Long nose, big dihedral — flies the straightest.',
  '少折一道，翼面宽而平，飞得慢': 'One fold fewer; broad flat wings, a slow drift.',
  '龙骨宽、翼展窄，重心稳': 'Wide keel, narrow span — steady.',
  '翼尖下折，像鸟一样滑': 'Wingtips folded down; glides like a bird.',
  '机头切平，钝头最稳': 'Flat-cut nose — the steadiest flier.',
};
