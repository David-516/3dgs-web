# 3DGS Web 查看器

基于 Three.js 内置 Gaussian Splat 的网页端 3D 高斯泼溅查看器，支持模型加载、爆炸/复原动画、手动旋转与自转控制。

![Three.js](https://img.shields.io/badge/Three.js-0.187-black)
![Vite](https://img.shields.io/badge/Vite-8.4-646CFF)

## 功能特性

- **3DGS 渲染**：使用 Three.js `GaussianSplat` + WebGPURenderer（无 WebGPU 时回退 WebGL2）实时渲染高斯泼溅场景
- **点击爆炸 / 复原**：点击画布，粒子从模型中心炸开；再次点击，粒子聚拢并弹性绽放复原
- **手动旋转**：X/Y/Z 三轴滑块调整模型角度，度数框可直接点击输入（-180°~180°）
- **自转速度**：0~5 无级调节，设为 0 时停止自转
- **本地上传**：选择本地 `.ply` 文件即时切换模型（仅在浏览器解析，不上传服务器）
- **降采样**：内置 STEP 抽稀，大模型也可流畅运行
- **现代化 UI**：玻璃拟态面板、渐变滑块、实时数值显示

## 技术栈

- Vite 8.4（构建工具）
- Three.js 0.187（`three/webgpu`、`GaussianSplatPLYLoader`、`GaussianSplat`）
- TSL 节点材质（爆炸粒子）

运行时依赖仅 `three` 一个包，无需 Spark 或 GaussianSplats3D。

## 快速开始

```bash
# 克隆仓库
git clone https://github.com/David-516/3dgs-web.git
cd 3dgs-web

# 安装依赖
npm install

# 启动开发服务器
npm run dev

# 生产构建，产物在 dist/
npm run build

# 本地预览构建产物
npm run preview

```
## 项目结构
```bash
gs-web/
├── index.html              # 页面与控制面板 UI
├── src/
│   └── main.js             # 渲染器、模型加载、动画、交互逻辑
├── public/
│   └── splats/
│       └── lotus_painting_3dgs_262144.ply   # 示例 3DGS 模型（26 万 splat）
└── package.json
```

## 使用说明
- 旋转模型：拖动 X/Y/Z 滑块，或点击滑块右侧度数框直接输入角度。
- 爆炸 / 复原：在画布空白处单击（拖动不会触发）。
- 调节自转：拖动「自转」滑块，0 表示停止。
- 切换模型：点击「切换 .ply 模型」按钮选择本地文件。文件必须是 3DGS 格式的 PLY（含 scale_*、rot_*、f_dc_*、opacity 等属性），普通网格 PLY 会加载失败。
