# 马赛马拉自然志

**Hyper3D + Blender 建模的 3D 实时互动科普沙盘。一张桌子，装下整片马赛马拉。**

![马赛马拉自然志 主图](video/out/images/00_main.jpg)

开着吉普车沿一条路走完 11 站，看 10 块栖息地、15 种生物。点动物，它会回应你；砍树、放火、排污，再亲手把草原修好。白天黑夜、晴雨沙尘随手切换，还能举起相机拍一张三星照片。浏览器打开就能玩，电脑和手机都有适配的布局。

| 139× 模型压缩 | 50× 减面 | 98 fps | 10 · 15 · 24h |
|:---:|:---:|:---:|:---:|
| 原始模型 2,084 MB → 15.03 MB | 每只动物 50 万面 → 1 万面 | WebGPU 高画质，本机核显 | 10 块栖息地 · 15 种生物 · 24 小时 + 4 种天气 |

**宣传片（30 秒）**：[压缩版](https://github.com/Wilder1222/maasai-mara-nature-journal/releases/download/v1.0.0/mara_promo_30s_share.mp4) · [高清建模版](https://github.com/Wilder1222/maasai-mara-nature-journal/releases/download/v1.0.0/mara_promo_30s_hd_share.mp4)　**下载即玩**：[Releases v1.0.0](https://github.com/Wilder1222/maasai-mara-nature-journal/releases/tag/v1.0.0)（下载 `maasai-mara-webp.zip` 或 `maasai-mara-ktx2.zip`，解压后双击 `index.html`）

---

## 目录

- [产品亮点](#产品亮点)
- [快速开始](#快速开始)
- [实现过程](#实现过程)
- [技术要点](#技术要点)
- [项目结构](#项目结构)
- [已知限制](#已知限制)
- [文档索引](#文档索引)
- [素材与许可](#素材与许可)

---

## 产品亮点

### 一张桌子，一整片草原

10 块拼图状的栖息地拼成 20 × 20 m 的沙盘：雪山山麓、金合欢清泉、狮岩、红土荆棘、沼泽泥潭、花海裂谷池、白蚁丘草坡、浅金草原、高冠金合欢，还有河湾营地。一条沙路串起 11 站，拼缝自然过渡，看不出接口。

![沙盘](video/out/images/01_board.jpg)

### 真正的 3D 建模

每个动物、道具、板块都由 Hyper3D Rodin（Gen-2.5，Max 档）生成高模，再在 Blender 里减面、展 UV、烘焙贴图、绑骨骼。每种动物 4 段动作：待机、温和回应、发怒、走路。

![场地白模](video/out/images/02_clay.jpg)

![3D 建模](video/out/images/03_animals.jpg)

### 139 倍模型压缩

36 个高模原本共 2,084 MB，进网页只剩 15.03 MB。每只动物 50 万面减到 1 万面，贴图 6144 px 减到 1024 px，细节烘进颜色和法线贴图。

![模型压缩](video/out/images/04_compress.jpg)

### 极致性能

WebGPU 白天首页 98 fps（Intel Arc 核显，Chrome，1600 × 900）。300 只角马过河，由计算着色器驱动，只多 2 次绘制。没有 WebGPU 的设备自动走 WebGL2；连续 9 秒低于 40 帧时自动降到 lite 档。

![性能](video/out/images/05_perf.jpg)

### 24 小时 + 4 种天气

0–24 时滑块，日出、日落、月升连续过渡；晴朗、阵雨、沙尘、萤火 4 种天气。下雨时地面和岩石慢慢变湿，水面泛起雨圈；夜里有银河和星空，车灯、帐篷窗、篝火亮起来。

![时间天气](video/out/images/06_time_weather.jpg)

### 能破坏，也能修好

点一下动物播温和回应，连点 3 下它就发怒。砍树、套索、野火、污水、越野 5 类破坏都能修复：野火烧出一片会蔓延的焦土，修好后绿波一圈圈长回来；污水铺开油膜，净化时青色波扫过。点「大迁徙」，角马群列队、集结、渡过马拉河再回来。

![可交互](video/out/images/07_interact.jpg)

### 边玩边学

10 张物种卡：学名、IUCN 红色名录等级、身体数据、脾气、栖息地，附实拍短片和资料来源，一键跳到它的栖息地。另有 6 道生态测验，探险护照集 12 枚印章。

![知识交互](video/out/images/08_knowledge.jpg)

### 拍照模式

取景器、跟着主体走的移轴模糊，按构图和时机打 1–3 星，空格快门，照片存进本机相册（最多 40 张）。

![拍照模式](video/out/images/09_photo.jpg)

### 三个版本，一份代码

| 版本 | 贴图 | 适合 |
|---|---|---|
| WebP 交付版 | WebP，下载小 | 默认交付 |
| KTX2 显存优化版 | KTX2（Basis ETC1S），显存里保持压缩，全部加载完 450 → 274.5 MB | 手机、显存小的设备 |
| 原始高清建模版 | Hyper3D 原始模型（每个约 50 万面、6144 px，KTX2 UASTC） | 电脑上看细节、截图、录视频 |

![三个版本](video/out/images/10_versions.jpg)

全部产品图（3840 × 2160，另有竖版主图 `00v_main.jpg` 和 3:4 封面 `00c_cover.jpg`）在 [`video/out/images/`](video/out/images/)，做法见 [`docs/1205-产品图总结.md`](docs/1205-产品图总结.md)。

---

## 快速开始

要求：Node.js 18 以上，Chrome / Edge（有 WebGPU 用 WebGPU，否则 WebGL2）。

```bash
npm install
npm run dev            # 开发服务器，绑定 127.0.0.1
npm run build          # tsc --noEmit + vite build → dist/
npm run preview        # 预览 dist/
```

| 命令 | 作用 |
|---|---|
| `npm run ktx2:models` → `npm run build:ktx2` | KTX2 版：`public/models` → `ktx2/models`，再打包到 `dist-ktx2/` |
| `npm run dev:hd` / `npm run build:hd` | 高清建模版，要本机的 `hd/models`（原始模型，不在 git 里） |
| `npm run release` | 三个版本各出项目代码 `src.zip`，WebP / KTX2 版另出双击就能打开的 `dist.zip` → `release/`（要 7-Zip） |
| `npm run pack:xiaomi` | 小米浏览器互动应用提交包（KTX2 版） |
| `npm test` / `npm run test:quick` | 构建后在无头 Chrome 里跑加载、交互、碰撞、兽群、界面、性能检查（约 15 / 7 分钟） |
| `node tools/budget.mjs` | 每个模型的大小、面数、贴图尺寸和预算对照表 |

常用调试参数：`?debug`（暴露 `window.__mara`）、`?renderer=webgl`（强制 WebGL2）、`?quality=lite|high`、`?perf`（GPU 计时）、`?ao=off|only|split`。完整列表见 [`docs/1204-v2交付总结.md`](docs/1204-v2交付总结.md) 第 6.2 节。

---

## 实现过程

### 制作管线

```
PRD 方案（v2.0，40 张资产参考图，35 个模型清单）
  → Hyper3D Rodin Gen-2.5（Max）：36 个高模，每个约 50 万面、6144 px 贴图
  → Blender 5.3（经 Blender MCP 驱动本机 Blender）：焊接、Collapse 减面到约 1 万面、展 UV、Cycles 烘焙颜色和法线
  → 板块：射线测高 → 按拼图轮廓重建顶面 → 地层墙和底座 → 从原模烘焙；A* 找路铺沙路
  → Hyper3D 自动绑骨（14 个角色）+ 4 段动作：Idle / ReactCalm / ReactAngry / Walk
  → glTF 分包：meshopt 几何压缩 + WebP / KTX2 贴图，manifest 分级加载
  → 网页：React 19 + React Three Fiber 9 + three.js 0.181 WebGPURenderer（TSL 着色），无 WebGPU 时走 WebGL2
```

### 时间线

| 日期 | 阶段 | 做了什么 |
|---|---|---|
| 12-01 | v1 沙盘 | 按 PDF 方案在本机 Blender 里搭 11 块地块：几何节点叶簇、HDRI 布光、Poly Haven 扫描岩石、渲染置换、按水深着色的水、合成调色；导出网页模型，Vite + React + R3F 网页跑起来 |
| 12-02 | 渲染升级与规划 | 网页换成 WebGPU 渲染器：TSL 后处理（GTAO → AgX → 调色 → SMAA）、GPU FFT 水波、着色组件、静态合批、着色器预编译；定 v2 全功能规划；大象试点打通「生成 → 减面烘焙 → 绑定 → 网页」 |
| 12-03 | v2 M1–M4 | M1 全部模型减面烘焙；M2 10 块板块拼合；M3 路、停靠点、水面和 P1 道具；M4 14 个角色绑定 + 4 段动画、角马远景 LOD |
| 12-03 – 12-04 | v2 M5–M7 | M5 分包和分级加载、夜灯、画面对齐参考图、自然接缝、物种卡、板块 AO 细节、壳层草；M6 性能（lite 档、特效对象池、阴影精简）；M7 最终渲染、对比图、交付总结 |
| 12-04 | 加分项 1–3 | P2 生物（探险家、尼罗鳄、汤氏瞪羚、秃鹫、路牌望远镜）；24 小时太阳 + 4 种天气 + 变湿；GPU Boids 迁徙兽群（WebGPU 300 只，WebGL2 15 只） |
| 12-05 | 加分项 4 与三个版本 | 移轴摄影 + 本机相册、生态遮罩（野火焦土 / 再生，污水油膜 / 净化）；KTX2 版；原始高清建模版；双击 `index.html` 就能打开的静态包；「大迁徙」按需加载；加载页进度条 |
| 12-05 | 宣传 | 30 秒宣传片（v1 → v2 → 高清建模版）；产品主图和 10 张副图；改名「马赛马拉自然志」 |
| 12-06 | 打磨与提交 | 吉普车和动物互相避让；小米浏览器规则（手机布局、触摸拖动、无外链、出错重载、切后台静音）和提交包；一轮优化：`npm test`、WebGL2 少画几次、短片点播、真实录音、走路摆臂、雨停在树冠上；飞书宣传卡片、3:4 封面 |

每个阶段的细节、数据和对比图在 [`docs/`](docs/)。

### 主要决策

| 决策 | 理由 |
|---|---|
| 用 Blender MCP 驱动本机打开的 Blender，每步截图对照 | 要在真实 Blender 里做、每步可看；不拿方块球体拼模型 |
| 板块不直接布尔原模，射线测高后按共用轮廓重建顶面 | 原模 50–100 万面，布尔慢、易出坏面；相邻两块共用一条轮廓，缝能对齐 |
| 接缝：顶面拉到共用轮廓、两边高度对齐、贴图跨缝渐变 | 内缩会留下约 10 cm 的暗槽 |
| 每个顶点最多 4 个骨骼权重 | three.js 只读 4 个 |
| `WebGPURenderer` + TSL，一套着色代码两个后端 | 无 WebGPU 时自动走 WebGL2，画面一致 |
| 加载时用 `compileAsync` 并行预编译全部着色器 | 首帧同步编译会卡 1–5 s |
| 新加灯光一律避免（车灯常驻、亮度为 0；花豹眼睛只发光不加灯） | 增删灯光会让所有着色器重编，画面卡几秒 |
| 雨滴、沙尘、萤火在顶点着色器里算位置 | 1 万雨滴不占 CPU；天气关时帧率不变 |
| 迁徙兽群点按钮才下载 | 开场不为它多等 |
| 双击打开靠构建后转换（`tools/file-dist.mjs`） | 项目代码和普通构建不变；放到网站上照常能用 |

### 验证

- `npm test`：构建后在无头 Chrome 里跑加载、交互（每种动物的温和 / 发怒）、猎豹跳白蚁丘（向前跳下、不倒走）、吉普车与动物碰撞、兽群、天窗摄影师、双击包、界面、WebGL2 绘制次数。
- 两个后端（WebGPU、WebGL2）都跑过全部交互，0 报错。
- 帧率和加载时间在同一台机器上前后交替测，数据记在各阶段文档里。

---

## 技术要点

- **渲染**：three.js `WebGPURenderer` + TSL 节点材质；后处理 GTAO（半分辨率）→ AgX → 显示空间调色 → SMAA；自动 lite 档（关 GTAO、阴影隔帧、草 6 层）。
- **水**：FFT 波场（Phillips 谱，WebGPU 计算着色器 128²；WebGL2 在 CPU 上算 64²），折射水底，按水深着色，雨圈画在水的着色器里。
- **植被**：5 块草甸 10 层壳层草 + 300 丛 3D 草团，随时段变化的风。
- **动物**：蒙皮动画，屏幕外暂停、远处降频；在自己的板块上漫游、避障、避开吉普车；瞪羚、秃鹫、角马有远景 LOD。
- **兽群**：GPU Boids，规则数值只有一份（`src/scene/herd/rules.ts`），WebGPU 跑计算着色器，WebGL2 跑同规则的 CPU 版；远景用顶点动画贴图。
- **生态遮罩**：一张 256 × 256 运行时贴图，驱动焦土蔓延、再生绿波、油膜和净化。
- **加载**：manifest 分两组，先板块后其余；加载页按已下载字节走进度条，模型、着色器、声音、图片都好了才进沙盘。
- **声音**：草原昼夜环境声、雨声和 7 种动物的真实录音，其余合成；第一次点击或按键时开声音。

---

## 项目结构

```
src/
  scene/        3D 场景：World（板块、道具）、Animals、Jeep、Herd + herd/、Weather、Atmosphere、Photo、PostFX、eco、quality …
  scene/gpu/    TSL 材质、FFT 水波、噪声贴图
  ui/           HUD、导览图、物种卡、测验、护照、相册、摄影模式
  data/         物种、地块、测验、相册、预加载清单
  store/        zustand 状态仓库
  audio/        声音
public/
  models/       网页模型（板块、动物、道具、草、manifest.json）
  media/        动物实拍短片和封面（署名见 CREDITS.md）
  sounds/       录音（来源和许可见 CREDITS.md）
  art/          参考图和 UI 图
models/
  scripts/      Blender 管线脚本（v2_*.py）
  renders/      渲染图和各步对比图
  refs/         方案参考图
tools/          打包、KTX2、双击包转换、预算、小米提交包、测试（tools/test/）
video/          宣传片录制和剪辑脚本、产品图版面、飞书卡片、成片图片
docs/           各阶段总结
```

不在 git 里的大文件：Hyper3D 原始模型（`models/gen/**/*.glb`）、Blender 工程（`*.blend`）、`models/work/`、高清版模型（`hd/`）、录制素材和成片视频（`video/**/*.mp4`）。

---

## 已知限制

- 只在本机（Intel Arc 核显，Chrome）测过，手机、平板、Safari、Firefox 没有真机测。
- WebGL2 回退在 4 倍 CPU 降速下帧率仍偏低，瓶颈是 three.js WebGL 后端每帧的逐物体开销。
- WebP 版贴图在显存里不压缩，要省显存用 KTX2 版。
- 秃鹫只停不飞：它的骨架没有翅膀骨骼。
- 照片只存在本机浏览器里；移轴是屏幕空间模糊，不是真的景深。

---

## 文档索引

| 文档 | 内容 |
|---|---|
| [`docs/1201-开发总结.md`](docs/1201-开发总结.md) | v1：Blender 沙盘、WebGPU 网页、决策与验证 |
| [`docs/1202-全功能交付规划.md`](docs/1202-全功能交付规划.md) | v2 规划、体积预算、大象试点 |
| [`docs/交付目标提示词.md`](docs/交付目标提示词.md) | v2 交付目标、里程碑、验收标准 |
| [`docs/1204-v2交付总结.md`](docs/1204-v2交付总结.md) | v2 交付：M1–M7、加分项 1–4、预算、验证、管线、提交记录 |
| [`docs/1205-高精度版总结.md`](docs/1205-高精度版总结.md) | 原始高清建模版 |
| [`docs/1205-宣传片总结.md`](docs/1205-宣传片总结.md) | 30 秒宣传片：分镜、声音、录制和剪辑 |
| [`docs/1205-产品图总结.md`](docs/1205-产品图总结.md) | 产品主图、副图、飞书卡片、3:4 封面 |
| [`docs/1206-小米浏览器提交校验.md`](docs/1206-小米浏览器提交校验.md) | 小米浏览器提交包校验 |

---

## 素材与许可

| 素材 | 来源 | 许可 |
|---|---|---|
| 板块、动物、道具、队员模型；动物绑定 | Hyper3D Rodin（作者账号生成） | 作者所有，按 Hyper3D 条款 |
| 方案参考图 | 作者提供 | 作者所有 |
| 贴图、HDRI、扫描岩石 | [Poly Haven](https://polyhaven.com) | CC0 |
| 动物实拍短片和封面 | Wikimedia Commons，逐段署名见 [`public/media/CREDITS.md`](public/media/CREDITS.md) | CC BY / CC BY-SA |
| 环境声和动物录音 | 见 [`public/sounds/CREDITS.md`](public/sounds/CREDITS.md) | CC0 / CC BY / CC BY-SA |
| three.js、React、R3F、drei、zustand、camera-controls、Tailwind CSS、glTF-Transform | npm | MIT |
| 图标 | lucide-react | ISC |

项目代码暂未指定开源许可。
