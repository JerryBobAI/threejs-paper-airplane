# 照片纸飞机

把一张照片折成纸飞机：五道折痕来回 scrub，蓄力放飞，拖拽环着看它飞。五种折法，午后阳光桌面木纹——折的是你的照片。

在线玩：[onemac.fun/world/paper-plane/](https://onemac.fun/world/paper-plane/) ｜ 档案页：[onemac.fun/works/paper-plane/](https://onemac.fun/works/paper-plane/)

![照片纸飞机首页，窗边的照片和五种折法](docs/screenshots/home.jpg)

<details>
<summary>照片折成纸飞机，准备放飞</summary>

![照片折成纸飞机，准备放飞](docs/screenshots/play.jpg)

</details>

## 本地运行

```bash
npm run serve       # serve.mjs 起静态服务
npm run shot        # 截图工具
```

## 结构

```
index.html   交互主体
src/         折痕时轴 / 纸面形变网格 / 放飞轨迹
vendor/      three.js 本地依赖
assets/      桌面木纹等贴图
tools/ · shots/  本地工具与截图（不进 one-mac）
```

## 部署（onemac.fun）

one-mac 的 `public/paper-plane/` 排除 tools/shots/package.json 等本地物料后整目录同步（`scripts/sync-sites.sh paper-plane`）。注意目录名不同：本仓库叫 `threejs-paper-airplane`，one-mac 落点叫 `paper-plane`。

GitHub 仓库用途：源码备份（JerryBobAI/threejs-paper-airplane，private）。
