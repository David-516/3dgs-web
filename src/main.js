import * as THREE from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GaussianSplatPLYLoader } from 'three/addons/loaders/GaussianSplatPLYLoader.js';
import { GaussianSplat } from 'three/addons/objects/GaussianSplat.js';
import { createGaussianSplatGeometry } from 'three/addons/utils/GaussianSplatUtils.js';
import { instancedBufferAttribute, uniform, shapeCircle } from 'three/tsl';

// ===== 渲染器 / 场景 / 相机 =====
const container = document.querySelector('#app');

const renderer = new THREE.WebGPURenderer({
  alpha: true,
  powerPreference: 'high-performance',
  outputBufferType: THREE.UnsignedByteType
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
container.appendChild(renderer.domElement);
await renderer.init();

const scene = new THREE.Scene();
scene.background = null; // 用 CSS 渐变背景

const camera = new THREE.PerspectiveCamera(
  50, window.innerWidth / window.innerHeight, 0.01, 100
);
camera.position.set(0, 0, 3);

const controls = new OrbitControls(camera, renderer.domElement);
controls.autoRotate = true;
controls.autoRotateSpeed = 5.0;
controls.enableDamping = true;

// ===== 用户旋转枢轴：承载手动调整的旋转，放在模型中心 =====
// splats / particles 自身的 rotation.x = π 是模型正立的基准，不被动；
// 用户旋转统一作用在 pivot 上，二者互不干扰。
const pivot = new THREE.Group();
scene.add(pivot);
let modelPivotCenter = new THREE.Vector3();

// ===== 全局状态 =====
const plyLoader = new GaussianSplatPLYLoader();
const STEP = 1; // 上传的模型很大时改成 4 或 8，可明显减卡

let geometry;
let splats;
let particles;
let burstMaterial;
let uBurst;
let localSphere;

let phase = 'idle'; // idle | exploding | exploded | reassembling | blooming
let phaseT = 0;

const BURST_TIME = 0.7;
const REBUILD_TIME = 0.9;
const BLOOM_TIME = 0.55;

const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeInOutCubic = (t) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const easeOutBack = (t) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};

const statusEl = document.querySelector('#status');
const inputEl = document.querySelector('#plyInput');
document.querySelector('#uploadBtn').onclick = () => inputEl.click();

// ===== 手动旋转：只改 pivot 的 rotation，不动 splats/particles 的正立基准 =====
const DEG = Math.PI / 180;
const rotX = document.querySelector('#rotX');
const rotY = document.querySelector('#rotY');
const rotZ = document.querySelector('#rotZ');
const valX = document.querySelector('#valX');
const valY = document.querySelector('#valY');
const valZ = document.querySelector('#valZ');

function applyRotation() {
  pivot.rotation.set(
    Number(rotX.value) * DEG,
    Number(rotY.value) * DEG,
    Number(rotZ.value) * DEG
  );
  // 滑块驱动时回填输入框；正在编辑的那个不覆盖，避免打字被打断
  if (document.activeElement !== valX) valX.value = rotX.value;
  if (document.activeElement !== valY) valY.value = rotY.value;
  if (document.activeElement !== valZ) valZ.value = rotZ.value;
}
[rotX, rotY, rotZ].forEach((el) => el.addEventListener('input', applyRotation));

// 输入框 → 滑块 → 模型：实时更新，clamp 到 [-180, 180]
function bindNumberInput(inputEl, rangeEl) {
  inputEl.addEventListener('input', () => {
    const raw = inputEl.value.trim();
    if (raw === '' || raw === '-') return; // 允许中间输入态
    let v = Number(raw);
    if (!Number.isFinite(v)) return;
    v = Math.max(-180, Math.min(180, v));
    rangeEl.value = v;
    pivot.rotation.set(
      Number(rotX.value) * DEG,
      Number(rotY.value) * DEG,
      Number(rotZ.value) * DEG
    );
  });
  // 失焦/回车时规范化回显（空值或越界 → 恢复当前滑块值）
  const normalize = () => {
    let v = Number(inputEl.value);
    if (!Number.isFinite(v)) v = Number(rangeEl.value);
    v = Math.max(-180, Math.min(180, v));
    rangeEl.value = v;
    inputEl.value = v;
  };
  inputEl.addEventListener('change', normalize);
  inputEl.addEventListener('blur', normalize);
}
bindNumberInput(valX, rotX);
bindNumberInput(valY, rotY);
bindNumberInput(valZ, rotZ);

function resetRotationUI() {
  rotX.value = rotY.value = rotZ.value = 0;
  pivot.rotation.set(0, 0, 0);
  applyRotation(); // 同步数值显示
}

// ===== 自转速度：0 停止，上限 5 =====
const spinSpeedEl = document.querySelector('#spinSpeed');
const spinValEl = document.querySelector('#spinVal');
function applySpinSpeed() {
  const v = Number(spinSpeedEl.value);
  controls.autoRotateSpeed = v;
  controls.autoRotate = v > 0; // 速度为 0 时彻底停止自转
  spinValEl.textContent = v.toFixed(1);
}
spinSpeedEl.addEventListener('input', applySpinSpeed);
applySpinSpeed(); // 同步初始值

// ===== 降采样：从原始 PLY geometry 抽取部分 splat =====
function downsample(raw, step = STEP) {
  const pos = raw.getAttribute('position');
  const cov = raw.getAttribute('covariance');
  const col = raw.getAttribute('color');
  const count = Math.ceil(pos.count / step);

  const centers = new Float32Array(count * 3);
  const covariances = new Float32Array(count * 6);
  const colors = new Uint8ClampedArray(count * 4);
  const sh = {};

  for (let d = 1; d <= 3; d++) {
    const a = raw.getAttribute(`sphericalHarmonics${d}`);
    if (!a) break;
    sh[`sh${d}`] = new Uint32Array(count * a.itemSize);
  }

  for (let j = 0; j < count; j++) {
    const i = j * step;
    for (let k = 0; k < 3; k++) centers[j * 3 + k] = pos.array[i * 3 + k];
    for (let k = 0; k < 6; k++) covariances[j * 6 + k] = cov.array[i * 6 + k];
    for (let k = 0; k < 4; k++) colors[j * 4 + k] = col.array[i * 4 + k];

    for (let d = 1; d <= 3; d++) {
      const src = raw.getAttribute(`sphericalHarmonics${d}`);
      if (!src || !sh[`sh${d}`]) break;
      for (let k = 0; k < src.itemSize; k++) {
        sh[`sh${d}`][j * src.itemSize + k] = src.array[i * src.itemSize + k];
      }
    }
  }

  return createGaussianSplatGeometry(centers, covariances, colors, sh);
}

// ===== 用 splat 中心点构建爆炸粒子云 =====
function buildParticles(geom, center) {
  if (particles) {
    pivot.remove(particles);
    particles.material.dispose();
  }

  const pos = geom.getAttribute('position');
  const col = geom.getAttribute('color');
  const n = pos.count;

  const posArr = new Float32Array(pos.array);
  const colArr = new Float32Array(n * 3);
  const dirArr = new Float32Array(n * 3);

  for (let j = 0; j < n; j++) {
    colArr[j * 3]     = col.array[j * 4]     / 255;
    colArr[j * 3 + 1] = col.array[j * 4 + 1] / 255;
    colArr[j * 3 + 2] = col.array[j * 4 + 2] / 255;

    // 从模型中心向外的方向 + 随机扰动（索引统一用 j，避免 STEP>1 时越界）
    const dx = pos.array[j * 3]     - center.x;
    const dy = pos.array[j * 3 + 1] - center.y;
    const dz = pos.array[j * 3 + 2] - center.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    const s = 0.15 + Math.random() * 0.35;

    dirArr[j * 3]     = (dx / len) * s;
    dirArr[j * 3 + 1] = (dy / len) * s;
    dirArr[j * 3 + 2] = (dz / len) * s;
  }

  uBurst = uniform(0);
  burstMaterial = new THREE.PointsNodeMaterial({
    positionNode: instancedBufferAttribute(new THREE.InstancedBufferAttribute(posArr, 3))
      .add(
        instancedBufferAttribute(new THREE.InstancedBufferAttribute(dirArr, 3))
          .mul(uBurst)
      ),
    colorNode: instancedBufferAttribute(new THREE.InstancedBufferAttribute(colArr, 3)),
    opacityNode: shapeCircle(),
    size: 1.2,
    sizeAttenuation: false, // 关键：不让粒子近大远小，避免过绘卡顿
    transparent: true,
    depthWrite: false
  });

  particles = new THREE.Sprite(burstMaterial);
  particles.count = n;
  // 中心对齐到枢轴原点：变换后世界坐标不变，绕自身中心旋转
  particles.position.copy(modelPivotCenter).negate();
  particles.rotation.x = Math.PI; // 正立基准，和 splats 保持一致
  particles.visible = false;
  pivot.add(particles);
}

// ===== 换模型：释放旧资源 → 建新 splats → 对焦相机 → 重建粒子 =====
function setModel(newGeometry, name = 'model') {
  phase = 'idle';
  phaseT = 0;

  if (particles) {
    pivot.remove(particles);
    particles.material.dispose();
    particles = null;
  }
  if (splats) {
    pivot.remove(splats);
    splats.dispose();
    splats = null;
  }
  geometry?.dispose();

  geometry = newGeometry;
  localSphere = geometry.boundingSphere.clone();

  // 模型正立基准（绕 X 轴 180°），只用于算枢轴位置，不作为用户可调旋转
  const baseQuat = new THREE.Quaternion()
    .setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
  modelPivotCenter = localSphere.center.clone().applyQuaternion(baseQuat);

  // 枢轴放在旋转后的模型中心，并归零用户旋转（换模型时复位）
  pivot.position.copy(modelPivotCenter);
  pivot.rotation.set(0, 0, 0);

  // splats 偏移 -center，使得「枢轴变换 → 正负抵消」后世界坐标与原来一致，
  // 但旋转枢轴时变成绕模型自身中心旋转，而不是绕世界原点
  splats = new GaussianSplat(geometry, { autoSort: true });
  splats.rotation.x = Math.PI;                       // 正立基准，不动
  splats.position.copy(modelPivotCenter).negate();
  pivot.add(splats);

  // 相机对焦（枢轴中心即旋转后的世界中心，半径不受旋转影响）
  const radius = Math.max(localSphere.radius, 0.01);
  const distance = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov) * 0.5);

  controls.target.copy(modelPivotCenter);
  camera.position.copy(modelPivotCenter).add(new THREE.Vector3(0, 0, distance * 1.2));
  camera.near = Math.max(distance / 1000, 0.001);
  camera.far = distance * 10;
  camera.updateProjectionMatrix();
  controls.update();

  buildParticles(geometry, localSphere.center);
  resetRotationUI(); // 同步 UI 到归零状态

  const count = geometry.getAttribute('position').count;
  statusEl.textContent = `已加载 ${name}（${count} splats）`;
}

// ===== 初始加载 =====
const initialRaw = await plyLoader.loadAsync('/splats/lotus_painting_3dgs_262144.ply');
setModel(downsample(initialRaw, STEP), 'lotus_painting');

// ===== 上传本地 .ply 切换模型（仅在浏览器本地解析，不上传服务器）=====
inputEl.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;

  statusEl.textContent = `正在解析 ${file.name} ...`;

  try {
    const buffer = await file.arrayBuffer();
    const raw = plyLoader.parse(buffer);
    setModel(downsample(raw, STEP), file.name);
  } catch (err) {
    console.error(err);
    statusEl.textContent = '加载失败，请确认是 3DGS PLY 文件';
    alert('加载失败：' + err.message);
  } finally {
    e.target.value = ''; // 允许重复选择同一个文件
  }
});

// ===== 窗口缩放 =====
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ===== 动画循环：爆炸 / 聚拢 / 弹性绽放 =====
let prevTime = performance.now();
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min((now - prevTime) / 1000, 0.05); // 限制单帧步长，防卡顿跳变
  prevTime = now;

  controls.update();

  if (phase === 'exploding') {
    phaseT += dt / BURST_TIME;
    uBurst.value = easeOutCubic(Math.min(phaseT, 1));
    if (phaseT >= 1) {
      phase = 'exploded';
      phaseT = 0;
    }

  } else if (phase === 'reassembling') {
    phaseT += dt / REBUILD_TIME;
    const t = Math.min(phaseT, 1);
    const e = easeInOutCubic(t);

    uBurst.value = 1 - e;

    // 最后 30% 粒子缩小，避免突然消失
    if (t > 0.7) {
      particles.scale.setScalar(Math.max(0.001, 1 - (t - 0.7) / 0.3));
    }

    if (t >= 1) {
      particles.visible = false;
      splats.visible = true;
      splats.scale.setScalar(0.001);
      phase = 'blooming';
      phaseT = 0;
    }

  } else if (phase === 'blooming') {
    phaseT += dt / BLOOM_TIME;
    const t = Math.min(phaseT, 1);

    splats.scale.setScalar(Math.max(0.001, easeOutBack(t)));

    if (t >= 1) {
      splats.scale.setScalar(1);
      uBurst.value = 0;
      particles.scale.setScalar(1);
      phase = 'idle';
    }
  }

  renderer.render(scene, camera);
});

// ===== 区分点击与拖动：拖动不触发爆炸/复原 =====
const DRAG_THRESHOLD = 5;
let pointerDownPos = null;
let isPointerDown = false;

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  isPointerDown = true;
  pointerDownPos = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointerup', (e) => {
  if (!isPointerDown || e.button !== 0) return;
  isPointerDown = false;

  const dx = e.clientX - pointerDownPos.x;
  const dy = e.clientY - pointerDownPos.y;
  if (Math.hypot(dx, dy) > DRAG_THRESHOLD) return; // 拖动，交给 OrbitControls

  if (phase === 'idle') {
    phase = 'exploding';
    phaseT = 0;
    splats.visible = false;
    particles.visible = true;
    particles.scale.setScalar(1);

  } else if (phase === 'exploded') {
    phase = 'reassembling';
    phaseT = 0;
  }
});

renderer.domElement.addEventListener('pointerleave', () => {
  isPointerDown = false;
  pointerDownPos = null;
});
