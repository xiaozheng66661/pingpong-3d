// 3D 场景渲染：球馆、球台、球网、球拍、球、轨迹、粒子、震屏与相机
// 暴露 window.PPRender = { init(canvas, game), frame(game, dt), onEvents(events), addShake(amp) }
(function () {
  'use strict';

  // 与 core 约定的尺寸（逻辑坐标：桌面 y=0 平面；渲染时加 TABLE_Y 高度偏移）
  var TABLE_Y = 0.76;
  var HALF_W = 0.7625;
  var HALF_L = 1.37;
  var NET_H = 0.1525;
  var NET_HALF_W = 0.915;
  var BALL_R = 0.02;

  var TRAIL_N = 28;
  var MAX_PARTICLES = 220;

  var canvasEl = null;
  var renderer = null;
  var scene = null;
  var camera = null;

  var ballMesh = null;
  var ballLight = null;
  var playerPaddle = null;
  var aiPaddle = null;

  // 球拍显示位置（渲染层再做一次轻量平滑，掩盖逻辑步进）
  var disp = { px: 0, pz: 1.55, ax: 0, az: -1.55 };
  // 挥拍动画进度（1 → 0）
  var swing = { player: 0, ai: 0, playerUp: 0, playerSide: 0, aiUp: 0, aiSide: 0 };
  // 最近一帧玩家手势向量（事件回调里用来决定挥拍动画方向）
  var lastGesture = { active: false, nx: 0, nyTop: 0, stroke: 'flat' };

  var shakeAmp = 0;
  var shakeTime = 0;

  var animTime = 0;
  var camPos = null;
  var camLook = null;
  var desiredPos = null;
  var desiredLook = null;

  // 球轨拖尾（环形缓冲 + 时间戳淡出）
  var trailRing = new Float32Array(TRAIL_N * 3);
  var trailTime = new Float32Array(TRAIL_N);
  var trailPos = new Float32Array(TRAIL_N * 3);
  var trailCol = new Float32Array(TRAIL_N * 3);
  var trailGeo = null;
  var trailPoints = null;
  var trailHead = 0;
  var trailCount = 0;
  var trailLast = { x: 0, y: 0, z: 0, t: 0, valid: false };

  // 粒子池
  var particles = new Array(MAX_PARTICLES);
  var pCursor = 0;
  var pGeo = null;
  var pPoints = null;

  // 事件是否已在本帧通过 PPAudio.consume 转发进来
  var eventsThisFrame = false;
  // 兜底检测用的上一帧状态
  var lastScoreP = -1;
  var lastScoreA = -1;
  var lastRallyHits = 0;
  var lastScreen = '';

  var glowTex = null;
  var initialized = false;

  // 调色板（[r,g,b] 0..1）
  var PAL_WARM = [[1, 0.74, 0.38], [1, 0.92, 0.65], [1, 0.52, 0.26], [0.82, 0.96, 1]];
  var PAL_COOL = [[0.42, 0.84, 1], [0.72, 0.95, 1], [1, 1, 1], [0.35, 0.62, 1]];
  var PAL_WHITE = [[1, 1, 1], [0.82, 0.93, 1], [0.95, 0.97, 1]];
  var PAL_DUST = [[0.5, 0.62, 0.85], [0.36, 0.46, 0.68], [0.7, 0.8, 1]];

  function num(v, d) {
    return (typeof v === 'number' && isFinite(v)) ? v : (d || 0);
  }
  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // ---------------- 程序化贴图 ----------------
  function makeGlowTexture() {
    var c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    var g = c.getContext('2d');
    var grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.25, 'rgba(255,255,255,0.85)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.32)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    var tex = new THREE.CanvasTexture(c);
    return tex;
  }

  function makeFloorTexture() {
    var c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    var g = c.getContext('2d');
    var grad = g.createRadialGradient(256, 256, 16, 256, 256, 256);
    grad.addColorStop(0, '#1d2f52');
    grad.addColorStop(0.28, '#13203a');
    grad.addColorStop(0.62, '#0a1120');
    grad.addColorStop(1, '#04060c');
    g.fillStyle = grad;
    g.fillRect(0, 0, 512, 512);
    // 细网格，模拟场馆地胶拼接
    g.strokeStyle = 'rgba(120,170,255,0.055)';
    g.lineWidth = 1;
    for (var i = 0; i <= 512; i += 32) {
      g.beginPath(); g.moveTo(i + 0.5, 0); g.lineTo(i + 0.5, 512); g.stroke();
      g.beginPath(); g.moveTo(0, i + 0.5); g.lineTo(512, i + 0.5); g.stroke();
    }
    var tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  function makeBackdropTexture() {
    var c = document.createElement('canvas');
    c.width = 1024;
    c.height = 256;
    var g = c.getContext('2d');
    var grad = g.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, '#03050b');
    grad.addColorStop(0.55, '#060b17');
    grad.addColorStop(1, '#0b1426');
    g.fillStyle = grad;
    g.fillRect(0, 0, 1024, 256);

    // 观众席光斑（虚化 bokeh，无外部资源）
    var palette = [
      '255,214,150', '120,205,255', '255,255,255',
      '175,145,255', '255,160,90', '90,240,200'
    ];
    for (var i = 0; i < 280; i++) {
      var x = Math.random() * 1024;
      var y = 128 + Math.random() * 118;
      var r = 1.5 + Math.random() * 5;
      var col = palette[(Math.random() * palette.length) | 0];
      var a = 0.1 + Math.random() * 0.45;
      var rg = g.createRadialGradient(x, y, 0, x, y, r * 2.2);
      rg.addColorStop(0, 'rgba(' + col + ',' + a.toFixed(3) + ')');
      rg.addColorStop(0.5, 'rgba(' + col + ',' + (a * 0.4).toFixed(3) + ')');
      rg.addColorStop(1, 'rgba(' + col + ',0)');
      g.fillStyle = rg;
      g.beginPath();
      g.arc(x, y, r * 2.2, 0, Math.PI * 2);
      g.fill();
    }
    // 横向灯带
    var lg = g.createLinearGradient(0, 86, 1024, 86);
    lg.addColorStop(0, 'rgba(70,150,255,0)');
    lg.addColorStop(0.5, 'rgba(90,180,255,0.28)');
    lg.addColorStop(1, 'rgba(70,150,255,0)');
    g.fillStyle = lg;
    g.fillRect(0, 84, 1024, 3);

    var tex = new THREE.CanvasTexture(c);
    tex.encoding = THREE.sRGBEncoding;
    return tex;
  }

  function makeNetTexture() {
    var c = document.createElement('canvas');
    c.width = 256;
    c.height = 32;
    var g = c.getContext('2d');
    g.clearRect(0, 0, 256, 32);
    g.lineWidth = 1;
    g.strokeStyle = 'rgba(232,240,255,0.78)';
    for (var x = 0; x <= 256; x += 4) {
      g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, 32); g.stroke();
    }
    g.strokeStyle = 'rgba(232,240,255,0.62)';
    for (var y = 0; y <= 32; y += 4) {
      g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(256, y + 0.5); g.stroke();
    }
    var tex = new THREE.CanvasTexture(c);
    return tex;
  }

  // ---------------- 场景搭建 ----------------
  function buildArena() {
    // 地面
    var floor = new THREE.Mesh(
      new THREE.PlaneGeometry(60, 60),
      new THREE.MeshStandardMaterial({
        map: makeFloorTexture(), roughness: 0.48, metalness: 0.38
      })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    // 舞台灯环
    var ringMatA = new THREE.MeshBasicMaterial({
      color: 0x2f7dff, transparent: true, opacity: 0.20,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
    });
    var ringA = new THREE.Mesh(new THREE.RingGeometry(2.38, 2.43, 80), ringMatA);
    ringA.rotation.x = -Math.PI / 2;
    ringA.position.y = 0.004;
    scene.add(ringA);

    var ringMatB = new THREE.MeshBasicMaterial({
      color: 0xff9a3c, transparent: true, opacity: 0.10,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
    });
    var ringB = new THREE.Mesh(new THREE.RingGeometry(3.7, 3.74, 80), ringMatB);
    ringB.rotation.x = -Math.PI / 2;
    ringB.position.y = 0.004;
    scene.add(ringB);

    // 远端观众席背景
    var backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 4.5),
      new THREE.MeshBasicMaterial({ map: makeBackdropTexture() })
    );
    backdrop.position.set(0, 2.25, -8.6);
    scene.add(backdrop);

    // 两侧暗墙 + 竖向氛围灯条
    var wallMat = new THREE.MeshBasicMaterial({ color: 0x05080f });
    var wallL = new THREE.Mesh(new THREE.PlaneGeometry(18, 7), wallMat);
    wallL.position.set(-8.5, 3.2, -1.2);
    wallL.rotation.y = Math.PI / 2;
    scene.add(wallL);
    var wallR = new THREE.Mesh(new THREE.PlaneGeometry(18, 7), wallMat);
    wallR.position.set(8.5, 3.2, -1.2);
    wallR.rotation.y = -Math.PI / 2;
    scene.add(wallR);

    var stripGeo = new THREE.BoxGeometry(0.06, 2.8, 0.06);
    var stripCool = new THREE.MeshBasicMaterial({ color: 0x39b8ff, transparent: true, opacity: 0.5 });
    var stripWarm = new THREE.MeshBasicMaterial({ color: 0xff9a3c, transparent: true, opacity: 0.5 });
    var stripPositions = [
      [-8.35, -6.5, stripCool], [-8.35, -3.2, stripWarm],
      [8.35, -6.5, stripWarm], [8.35, -3.2, stripCool],
      [-8.35, 0.6, stripCool], [8.35, 0.6, stripCool]
    ];
    for (var i = 0; i < stripPositions.length; i++) {
      var sp = stripPositions[i];
      var strip = new THREE.Mesh(stripGeo, sp[2]);
      strip.position.set(sp[0], 2.1, sp[1]);
      scene.add(strip);
    }

    // 顶部灯架
    var trussMat = new THREE.MeshStandardMaterial({ color: 0x1a2234, roughness: 0.6, metalness: 0.65 });
    var trussGeo = new THREE.BoxGeometry(9.5, 0.16, 0.16);
    var trussA = new THREE.Mesh(trussGeo, trussMat);
    trussA.position.set(0, 5.3, -2.0);
    scene.add(trussA);
    var trussB = new THREE.Mesh(trussGeo, trussMat);
    trussB.position.set(0, 5.3, 1.6);
    scene.add(trussB);

    var fixtureMat = new THREE.MeshStandardMaterial({ color: 0x20283a, roughness: 0.5, metalness: 0.6 });
    var lensMat = new THREE.MeshBasicMaterial({ color: 0xfff0d6 });
    var fixtureGeo = new THREE.CylinderGeometry(0.17, 0.21, 0.28, 16);
    var lensGeo = new THREE.CircleGeometry(0.16, 16);
    var fxPos = [-2.6, 0, 2.6];
    for (var f = 0; f < fxPos.length; f++) {
      var fix = new THREE.Mesh(fixtureGeo, fixtureMat);
      fix.position.set(fxPos[f], 5.05, 0.35);
      scene.add(fix);
      var lens = new THREE.Mesh(lensGeo, lensMat);
      lens.rotation.x = Math.PI / 2;
      lens.position.set(fxPos[f], 4.9, 0.35);
      scene.add(lens);
    }

    // 光束体积感（加法混合锥体）
    var beamMat = new THREE.MeshBasicMaterial({
      color: 0xffe8c8, transparent: true, opacity: 0.014,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
    });
    var beamGeo = new THREE.ConeGeometry(1.3, 3.4, 28, 1, true);
    var beamA = new THREE.Mesh(beamGeo, beamMat);
    beamA.position.set(-0.8, 3.1, 0.1);
    scene.add(beamA);
    var beamB = new THREE.Mesh(beamGeo, beamMat);
    beamB.position.set(1.7, 3.1, -0.3);
    scene.add(beamB);

    // 灯光
    scene.add(new THREE.HemisphereLight(0x8fb0ff, 0x0a0e18, 0.3));

    var key = new THREE.SpotLight(0xfff2df, 0.95, 22, 0.68, 0.6, 1.1);
    key.position.set(0.5, 5.6, 1.0);
    key.target.position.set(0, TABLE_Y, 0);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 14;
    key.shadow.bias = -0.0006;
    scene.add(key);
    scene.add(key.target);

    var back = new THREE.SpotLight(0x6fc8ff, 0.55, 20, 0.62, 0.7, 1.2);
    back.position.set(-2.4, 4.9, -4.2);
    back.target.position.set(0, 0.8, -0.3);
    scene.add(back);
    scene.add(back.target);

    var warmRim = new THREE.PointLight(0xff9a4a, 0.5, 15, 1.6);
    warmRim.position.set(-3.6, 2.2, 2.8);
    scene.add(warmRim);

    var coolRim = new THREE.PointLight(0x3aa8ff, 0.5, 15, 1.6);
    coolRim.position.set(3.6, 2.4, -3.2);
    scene.add(coolRim);
  }

  function buildTable() {
    var group = new THREE.Group();

    // 蓝色台面
    var topMat = new THREE.MeshStandardMaterial({ color: 0x062a8c, roughness: 0.5, metalness: 0.08 });
    var top = new THREE.Mesh(new THREE.BoxGeometry(HALF_W * 2, 0.05, HALF_L * 2), topMat);
    top.position.y = TABLE_Y - 0.025;
    top.castShadow = true;
    top.receiveShadow = true;
    group.add(top);

    // 台面下沿包边
    var apron = new THREE.Mesh(
      new THREE.BoxGeometry(HALF_W * 2 + 0.028, 0.03, HALF_L * 2 + 0.028),
      new THREE.MeshStandardMaterial({ color: 0x041a52, roughness: 0.5, metalness: 0.3 })
    );
    apron.position.y = TABLE_Y - 0.064;
    apron.castShadow = true;
    group.add(apron);

    // 白色边线 / 中线
    var lineMat = new THREE.MeshStandardMaterial({
      color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.3, roughness: 0.55
    });
    var lineH = 0.0012;
    var lineY = TABLE_Y + 0.0009;
    var lw = 0.02;
    var sideLineGeo = new THREE.BoxGeometry(lw, lineH, HALF_L * 2);
    for (var sx = -1; sx <= 1; sx += 2) {
      var sideLine = new THREE.Mesh(sideLineGeo, lineMat);
      sideLine.position.set(sx * (HALF_W - lw / 2), lineY, 0);
      group.add(sideLine);
    }
    var endLineGeo = new THREE.BoxGeometry(HALF_W * 2, lineH, lw);
    for (var sz = -1; sz <= 1; sz += 2) {
      var endLine = new THREE.Mesh(endLineGeo, lineMat);
      endLine.position.set(0, lineY, sz * (HALF_L - lw / 2));
      group.add(endLine);
    }
    var centerLine = new THREE.Mesh(new THREE.BoxGeometry(0.004, lineH, HALF_L * 2), lineMat);
    centerLine.position.set(0, lineY, 0);
    group.add(centerLine);

    // 球网（透明网孔贴图）
    var netW = NET_HALF_W * 2;
    var net = new THREE.Mesh(
      new THREE.PlaneGeometry(netW, NET_H),
      new THREE.MeshBasicMaterial({
        map: makeNetTexture(), transparent: true, alphaTest: 0.1,
        side: THREE.DoubleSide, depthWrite: false, color: 0xdfe8ff, opacity: 0.95
      })
    );
    net.position.set(0, TABLE_Y + NET_H / 2, 0);
    group.add(net);

    // 网顶白边
    var tape = new THREE.Mesh(
      new THREE.BoxGeometry(netW, 0.016, 0.012),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.25, roughness: 0.5 })
    );
    tape.position.set(0, TABLE_Y + NET_H - 0.006, 0);
    tape.castShadow = true;
    group.add(tape);

    // 网柱与夹具
    var postMat = new THREE.MeshStandardMaterial({ color: 0x2a3345, roughness: 0.4, metalness: 0.7 });
    var postGeo = new THREE.CylinderGeometry(0.011, 0.011, NET_H + 0.02, 12);
    var clampGeo = new THREE.BoxGeometry(0.05, 0.045, 0.055);
    for (var ps = -1; ps <= 1; ps += 2) {
      var post = new THREE.Mesh(postGeo, postMat);
      post.position.set(ps * NET_HALF_W, TABLE_Y + (NET_H + 0.02) / 2 - 0.01, 0);
      post.castShadow = true;
      group.add(post);
      var clamp = new THREE.Mesh(clampGeo, postMat);
      clamp.position.set(ps * (HALF_W + 0.012), TABLE_Y - 0.034, 0);
      group.add(clamp);
    }

    // 桌腿与横梁
    var legMat = new THREE.MeshStandardMaterial({ color: 0x232c3d, roughness: 0.45, metalness: 0.7 });
    var legH = TABLE_Y - 0.08;
    var legGeo = new THREE.BoxGeometry(0.06, legH, 0.06);
    for (var lx = -1; lx <= 1; lx += 2) {
      for (var lz = -1; lz <= 1; lz += 2) {
        var leg = new THREE.Mesh(legGeo, legMat);
        leg.position.set(lx * 0.56, legH / 2, lz * 0.92);
        leg.castShadow = true;
        leg.receiveShadow = true;
        group.add(leg);
      }
    }
    var barX = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.04, 0.04), legMat);
    barX.position.set(0, 0.22, 0.92);
    group.add(barX);
    var barX2 = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.04, 0.04), legMat);
    barX2.position.set(0, 0.22, -0.92);
    group.add(barX2);
    var barZGeo = new THREE.BoxGeometry(0.04, 0.04, 1.9);
    for (var bz = -1; bz <= 1; bz += 2) {
      var barZ = new THREE.Mesh(barZGeo, legMat);
      barZ.position.set(bz * 0.56, 0.22, 0);
      group.add(barZ);
    }

    scene.add(group);
  }

  // nearColor: 朝向 +Z（玩家一侧/相机）的胶皮；farColor: 朝向 -Z 的胶皮
  function makePaddle(nearMat, farMat) {
    var g = new THREE.Group();
    var woodMat = new THREE.MeshStandardMaterial({ color: 0xcf9a5a, roughness: 0.72, metalness: 0.05 });
    var handleMat = new THREE.MeshStandardMaterial({ color: 0xa9743a, roughness: 0.68, metalness: 0.05 });

    var wood = new THREE.Mesh(new THREE.CylinderGeometry(0.077, 0.077, 0.010, 40), woodMat);
    wood.rotation.x = Math.PI / 2;
    g.add(wood);

    var rubberGeo = new THREE.CylinderGeometry(0.073, 0.073, 0.0045, 40);
    var near = new THREE.Mesh(rubberGeo, nearMat);
    near.rotation.x = Math.PI / 2;
    near.position.z = 0.0072;
    g.add(near);
    var far = new THREE.Mesh(rubberGeo, farMat);
    far.rotation.x = Math.PI / 2;
    far.position.z = -0.0072;
    g.add(far);

    var handle = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.108, 0.026), handleMat);
    handle.position.y = -0.078 - 0.05;
    g.add(handle);
    var cap = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.02, 0.03), handleMat);
    cap.position.y = -0.078 - 0.106;
    g.add(cap);

    g.traverse(function (o) {
      if (o.isMesh) o.castShadow = true;
    });
    return g;
  }

  function buildPaddles() {
    var redMat = new THREE.MeshStandardMaterial({
      color: 0xd02a24, roughness: 0.58, metalness: 0.06,
      emissive: 0x4a0c08, emissiveIntensity: 0.55
    });
    var blackMat = new THREE.MeshStandardMaterial({
      color: 0x17181f, roughness: 0.55, metalness: 0.08,
      emissive: 0x05060a, emissiveIntensity: 0.6
    });
    // makePaddle(nearMat +Z, farMat -Z)：
    // 玩家无旋转，+Z 朝相机显示红面；AI 绕 Y 转 180°，-Z 朝相机显示黑面
    playerPaddle = makePaddle(redMat, blackMat);
    aiPaddle = makePaddle(redMat, blackMat);
    playerPaddle.position.set(0, TABLE_Y + 0.125, 1.55);
    aiPaddle.position.set(0, TABLE_Y + 0.125, -1.55);
    scene.add(playerPaddle);
    scene.add(aiPaddle);
  }

  function buildBall() {
    var mat = new THREE.MeshStandardMaterial({
      color: 0xffffff, emissive: 0xfff4e2, emissiveIntensity: 0.6, roughness: 0.35, metalness: 0.0
    });
    ballMesh = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 20, 16), mat);
    ballMesh.castShadow = true;
    scene.add(ballMesh);

    ballLight = new THREE.PointLight(0xfff0d8, 0.55, 2.4, 1.6);
    scene.add(ballLight);
  }

  function buildEffects() {
    glowTex = makeGlowTexture();

    // ---- 拖尾 ----
    trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3).setUsage(THREE.DynamicDrawUsage));
    trailGeo.setAttribute('color', new THREE.BufferAttribute(trailCol, 3).setUsage(THREE.DynamicDrawUsage));
    var trailMat = new THREE.PointsMaterial({
      size: 0.052, map: glowTex, vertexColors: true, transparent: true,
      opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true
    });
    trailPoints = new THREE.Points(trailGeo, trailMat);
    trailPoints.frustumCulled = false;
    trailPoints.visible = false;
    scene.add(trailPoints);

    // ---- 粒子池 ----
    for (var i = 0; i < MAX_PARTICLES; i++) {
      particles[i] = {
        life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        r: 1, g: 1, b: 1, size: 0.1, grav: 0, drag: 2
      };
    }
    var pPos = new Float32Array(MAX_PARTICLES * 3);
    var pCol = new Float32Array(MAX_PARTICLES * 3);
    var pSize = new Float32Array(MAX_PARTICLES);
    pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
    pGeo.setAttribute('aColor', new THREE.BufferAttribute(pCol, 3).setUsage(THREE.DynamicDrawUsage));
    pGeo.setAttribute('aSize', new THREE.BufferAttribute(pSize, 1).setUsage(THREE.DynamicDrawUsage));

    var pMat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: glowTex } },
      vertexShader: [
        'attribute float aSize;',
        'attribute vec3 aColor;',
        'varying vec3 vColor;',
        'void main() {',
        '  vColor = aColor;',
        '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
        '  gl_PointSize = aSize * (420.0 / max(1.0, -mv.z));',
        '  gl_Position = projectionMatrix * mv;',
        '}'
      ].join('\n'),
      fragmentShader: [
        'uniform sampler2D uMap;',
        'varying vec3 vColor;',
        'void main() {',
        '  vec4 t = texture2D(uMap, gl_PointCoord);',
        '  gl_FragColor = vec4(vColor, t.a);',
        '}'
      ].join('\n'),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    pPoints = new THREE.Points(pGeo, pMat);
    pPoints.frustumCulled = false;
    scene.add(pPoints);
  }

  // ---------------- 特效逻辑 ----------------
  function burst(x, y, z, count, palette, speed, life, size, gravity) {
    for (var n = 0; n < count; n++) {
      var p = particles[pCursor];
      pCursor = (pCursor + 1) % MAX_PARTICLES;
      var a = Math.random() * Math.PI * 2;
      var up = 0.15 + Math.random() * 0.85;
      var sp = speed * (0.4 + Math.random() * 0.8);
      var ch = palette[(Math.random() * palette.length) | 0];
      p.life = p.max = life * (0.65 + Math.random() * 0.65);
      p.x = x + (Math.random() - 0.5) * 0.02;
      p.y = y + (Math.random() - 0.5) * 0.02;
      p.z = z + (Math.random() - 0.5) * 0.02;
      p.vx = Math.cos(a) * sp * (1 - up * 0.45);
      p.vz = Math.sin(a) * sp * (1 - up * 0.45);
      p.vy = sp * up * 0.9 + speed * 0.15;
      p.r = ch[0];
      p.g = ch[1];
      p.b = ch[2];
      p.size = size * (0.6 + Math.random() * 0.8);
      p.grav = gravity;
      p.drag = 1.8;
    }
  }

  function updateParticles(dt) {
    var pos = pGeo.attributes.position.array;
    var col = pGeo.attributes.aColor.array;
    var siz = pGeo.attributes.aSize.array;
    for (var i = 0; i < MAX_PARTICLES; i++) {
      var p = particles[i];
      var o = i * 3;
      if (p.life <= 0) {
        if (col[o] !== 0 || siz[i] !== 0) {
          col[o] = 0; col[o + 1] = 0; col[o + 2] = 0; siz[i] = 0;
        }
        continue;
      }
      p.life -= dt;
      if (p.life <= 0) {
        p.life = 0;
        col[o] = 0; col[o + 1] = 0; col[o + 2] = 0; siz[i] = 0;
        continue;
      }
      p.vy -= p.grav * dt;
      var d = Math.max(0, 1 - p.drag * dt);
      p.vx *= d;
      p.vz *= d;
      if (p.vy > 0) p.vy *= d;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.y < 0.01) {
        p.y = 0.01;
        p.vy = Math.abs(p.vy) * 0.35;
        p.vx *= 0.7;
        p.vz *= 0.7;
      }
      var k = p.life / p.max;
      var fade = k * Math.sqrt(k);
      pos[o] = p.x; pos[o + 1] = p.y; pos[o + 2] = p.z;
      col[o] = p.r * fade; col[o + 1] = p.g * fade; col[o + 2] = p.b * fade;
      siz[i] = p.size * (0.45 + 0.55 * k);
    }
    pGeo.attributes.position.needsUpdate = true;
    pGeo.attributes.aColor.needsUpdate = true;
    pGeo.attributes.aSize.needsUpdate = true;
  }

  function updateTrail(x, y, z, dt, visible, spinTop, spinSide) {
    spinTop = spinTop || 0;
    spinSide = spinSide || 0;
    if (!visible) {
      if (trailPoints.visible) trailPoints.visible = false;
      trailCount = 0;
      trailLast.valid = false;
      return;
    }
    trailPoints.visible = true;
    var dx = x - trailLast.x;
    var dy = y - trailLast.y;
    var dz = z - trailLast.z;
    var moved2 = dx * dx + dy * dy + dz * dz;
    if (!trailLast.valid || moved2 > 0.0005) {
      var ri = trailHead * 3;
      trailRing[ri] = x;
      trailRing[ri + 1] = y;
      trailRing[ri + 2] = z;
      trailTime[trailHead] = animTime;
      trailHead = (trailHead + 1) % TRAIL_N;
      if (trailCount < TRAIL_N) trailCount++;
      trailLast.x = x; trailLast.y = y; trailLast.z = z;
      trailLast.valid = true;
    }
    // 旋转表现（克制）：上旋拖尾偏暖且更长，下旋偏青且更短，侧旋偏紫；
    // 越旧的点沿旋转方向轻微弯曲，形成弧线感
    var life = 0.42 * (1 + 0.25 * clamp(spinTop, -1, 1));
    var cr = 0.55, cg = 0.86, cb = 1.0;
    if (spinTop > 0.02) {
      var wt = spinTop * 0.5;
      cr += (1.0 - cr) * wt;
      cg += (0.78 - cg) * wt;
      cb += (0.46 - cb) * wt;
    } else if (spinTop < -0.02) {
      var ct = -spinTop * 0.45;
      cr += (0.50 - cr) * ct;
      cg += (1.0 - cg) * ct;
      cb += (0.74 - cb) * ct;
    }
    if (Math.abs(spinSide) > 0.02) {
      var st = Math.min(1, Math.abs(spinSide)) * 0.3;
      cr += (0.96 - cr) * st;
      cg += (0.66 - cg) * st;
      cb += (0.98 - cb) * st;
    }
    var base = trailCount > 0 ? (trailHead - 1 + TRAIL_N) % TRAIL_N : 0;
    for (var i = 0; i < TRAIL_N; i++) {
      var o = i * 3;
      if (i < trailCount) {
        var j = ((base - i) % TRAIL_N + TRAIL_N) % TRAIL_N;
        var age = animTime - trailTime[j];
        var f = Math.max(0, 1 - age / life);
        f = f * f * (1 - i / TRAIL_N);
        var k = i / TRAIL_N;
        var curl = k * k;
        trailPos[o] = trailRing[j * 3] - spinSide * 0.07 * curl;
        trailPos[o + 1] = trailRing[j * 3 + 1] - spinTop * 0.09 * curl;
        trailPos[o + 2] = trailRing[j * 3 + 2];
        trailCol[o] = cr * f;
        trailCol[o + 1] = cg * f;
        trailCol[o + 2] = cb * f;
      } else {
        trailPos[o] = x; trailPos[o + 1] = y; trailPos[o + 2] = z;
        trailCol[o] = 0; trailCol[o + 1] = 0; trailCol[o + 2] = 0;
      }
    }
    trailGeo.attributes.position.needsUpdate = true;
    trailGeo.attributes.color.needsUpdate = true;
  }

  function addShake(amp) {
    shakeAmp = Math.min(0.16, Math.max(shakeAmp, amp));
  }

  // main.js 每帧把 drainEvents 的结果交给 consume（onEvents 为别名）
  function onEvents(events) {
    if (!initialized || !events || !events.length) return;
    eventsThisFrame = true;
    for (var i = 0; i < events.length; i++) {
      handleEvent(events[i]);
    }
  }

  function handleEvent(ev) {
    if (!ev || !ev.type) return;
    var hasPos = (typeof ev.x === 'number' && typeof ev.y === 'number' && typeof ev.z === 'number');
    var fallbackX = ballMesh ? ballMesh.position.x : 0;
    var fallbackY = ballMesh ? ballMesh.position.y : TABLE_Y + 0.02;
    var fallbackZ = ballMesh ? ballMesh.position.z : 0;
    var wx = hasPos ? ev.x : fallbackX;
    var wy = hasPos ? TABLE_Y + ev.y : fallbackY;
    var wz = hasPos ? ev.z : fallbackZ;
    if (hasPos && wy < 0.03) wy = 0.03;

    switch (ev.type) {
      case 'hit': {
        var power = clamp(num(ev.power, 0.6), 0, 1.5);
        // 挥拍方向：播放期间直接跟随实时手势；手势已松开或旧版事件则用事件里的旋转/stroke 推断
        var evUp = num(ev.spinTop, 0);
        var evSide = num(ev.spinSide, 0);
        if (!evUp && !evSide) {
          if (ev.stroke === 'topspin') evUp = 0.7;
          else if (ev.stroke === 'backspin') evUp = -0.7;
          else if (ev.stroke === 'sidespin') evSide = 0.7;
        }
        if (ev.by === 'ai') {
          swing.ai = 1;
          swing.aiUp = clamp(evUp, -1, 1);
          swing.aiSide = clamp(evSide, -1, 1);
          // 命中反馈克制化：粒子/震屏约为原来的四到五成
          burst(wx, wy, wz, 5, PAL_COOL, 0.8 + power * 0.35, 0.26, 0.095, 1.4);
          addShake(0.003 + 0.004 * power);
        } else {
          swing.player = 1;
          swing.playerUp = lastGesture.active ? lastGesture.nyTop : clamp(evUp, -1, 1);
          swing.playerSide = lastGesture.active ? lastGesture.nx : clamp(evSide, -1, 1);
          burst(wx, wy, wz, 6, PAL_WARM, 0.85 + power * 0.35, 0.28, 0.10, 1.5);
          addShake(0.004 + 0.006 * power);
        }
        break;
      }
      case 'bounce': {
        if (ev.on === 'table') {
          burst(wx, wy, wz, 5, PAL_COOL, 0.9, 0.26, 0.12, 2.4);
          addShake(0.007);
        } else if (ev.on === 'floor') {
          burst(wx, wy, wz, 7, PAL_DUST, 1.1, 0.36, 0.15, 2.8);
          addShake(0.006);
        } else {
          burst(wx, wy, wz, 9, PAL_WHITE, 1.0, 0.3, 0.13, 1.2);
          addShake(0.013);
        }
        break;
      }
      case 'net': {
        var nx = hasPos ? ev.x : 0;
        var ny = hasPos ? TABLE_Y + ev.y : TABLE_Y + 0.13;
        var nz = hasPos ? ev.z : 0;
        burst(nx, ny, nz, 10, PAL_WHITE, 1.1, 0.32, 0.14, 1.0);
        addShake(0.012);
        break;
      }
      case 'score': {
        if (ev.by === 'player') {
          burst(wx, wy, wz, 26, PAL_WARM, 2.3, 0.55, 0.22, 2.2);
          burst(wx, wy, wz, 14, PAL_COOL, 1.8, 0.5, 0.16, 1.6);
          addShake(0.055);
        } else {
          burst(wx, wy, wz, 22, PAL_COOL, 2.0, 0.5, 0.2, 2.0);
          addShake(0.045);
        }
        break;
      }
      case 'serve': {
        burst(wx, wy, wz, 6, PAL_WHITE, 0.7, 0.25, 0.12, 1.2);
        break;
      }
      case 'gameOver':
      case 'matchOver':
        addShake(0.08);
        break;
      default:
        break;
    }
  }

  // ---------------- 初始化 ----------------
  function init(canvas, game) {
    if (initialized) return;
    canvasEl = canvas;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas: canvasEl, antialias: true, powerPreference: 'high-performance'
      });
    } catch (e) {
      // WebGL 不可用时降级：不阻塞 UI 与核心逻辑
      renderer = null;
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(canvasEl.clientWidth || window.innerWidth, canvasEl.clientHeight || window.innerHeight, false);
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x05070f);
    scene.fog = new THREE.FogExp2(0x060a15, 0.036);

    var w = canvasEl.clientWidth || window.innerWidth;
    var h = canvasEl.clientHeight || window.innerHeight;
    camera = new THREE.PerspectiveCamera(50, w / Math.max(1, h), 0.1, 120);

    camPos = new THREE.Vector3(0, 2.3, 4.6);
    camLook = new THREE.Vector3(0, 0.82, -0.25);
    desiredPos = new THREE.Vector3();
    desiredLook = new THREE.Vector3();

    buildArena();
    buildTable();
    buildPaddles();
    buildBall();
    buildEffects();

    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    initialized = true;
  }

  function onResize() {
    if (!renderer || !camera || !canvasEl) return;
    var w = canvasEl.clientWidth || window.innerWidth;
    var h = canvasEl.clientHeight || window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
  }

  // ---------------- 每帧渲染 ----------------
  function frame(game, dt) {
    if (!initialized || !game || !game.state) return;
    dt = clamp(num(dt, 0.016), 0.0001, 0.05);
    animTime += dt;

    var s = game.state;
    var inMatch = s.screen === 'match';
    var ball = s.ball || {};
    var phase = s.phase || 'idle';

    // --- 球 ---
    var bx = 0, by = TABLE_Y + 0.02, bz = 0, ballVisible = false;
    if (inMatch) {
      if (ball.active !== false || phase === 'point') {
        bx = num(ball.x);
        by = TABLE_Y + num(ball.y);
        bz = num(ball.z);
        ballVisible = true;
      } else if (phase === 'serveReady') {
        // 发球准备：球在发球方手中
        if (s.server === 'ai') {
          bx = disp.ax + 0.07;
          bz = disp.az + 0.08;
        } else {
          bx = disp.px + 0.07;
          bz = disp.pz - 0.08;
        }
        by = TABLE_Y + 0.30;
        ballVisible = true;
      }
    } else {
      // 菜单/对阵表/结算背景：装饰性对拉，让场景保持活力
      var u = (animTime * 0.30) % 1;
      bx = Math.sin(u * Math.PI * 2) * 0.42;
      bz = 1.25 - u * 2.5;
      by = TABLE_Y + 0.03 + Math.sin(u * Math.PI) * 0.42;
      ballVisible = true;
    }

    ballMesh.position.set(bx, by, bz);
    ballMesh.visible = ballVisible;
    ballLight.visible = ballVisible;
    ballLight.position.set(bx, by + 0.03, bz);

    // --- 球拍 ---
    var pad = s.paddle || {};
    var tpX, tpZ, taX, taZ;
    if (inMatch) {
      tpX = num(pad.player && pad.player.x, 0);
      tpZ = num(pad.player && pad.player.z, 1.55);
      taX = num(pad.ai && pad.ai.x, 0);
      taZ = num(pad.ai && pad.ai.z, -1.55);
    } else {
      tpX = Math.sin(animTime * 0.8) * 0.36;
      tpZ = 1.55;
      taX = Math.sin(animTime * 0.8 + 0.6) * 0.36;
      taZ = -1.55;
    }
    if (inMatch) {
      // 比赛屏逻辑层已做指数平滑跟随，渲染层直通目标位置，避免二次延迟拖慢鼠标手感
      disp.px = tpX;
      disp.pz = tpZ;
      disp.ax = taX;
      disp.az = taZ;
    } else {
      // 菜单/过场的装饰性环拍保持慢速平滑
      var pk = 1 - Math.exp(-dt * 6);
      disp.px += (tpX - disp.px) * pk;
      disp.pz += (tpZ - disp.pz) * pk;
      disp.ax += (taX - disp.ax) * pk;
      disp.az += (taZ - disp.az) * pk;
    }

    // 手势姿态：上挑→拍面前倾(闭合)，下切→拍面后仰(开放)，横拉→侧摆
    var gest = inMatch ? s.gesture : null;
    var gActive = !!(gest && gest.active);
    var gNx = gActive ? clamp(num(gest.nx), -1, 1) : 0;
    var gNy = gActive ? clamp(num(gest.nyTop), -1, 1) : 0;
    lastGesture.active = gActive;
    lastGesture.nx = gNx;
    lastGesture.nyTop = gNy;
    lastGesture.stroke = (gest && gest.stroke) || 'flat';
    var postureX = -0.42 * gNy;
    var postureZ = -0.34 * gNx;

    if (swing.player > 0) swing.player = Math.max(0, swing.player - dt / 0.27);
    if (swing.ai > 0) swing.ai = Math.max(0, swing.ai - dt / 0.27);
    applyPaddle(playerPaddle, disp.px, disp.pz, false, swing.player, swing.playerUp, swing.playerSide, postureX, postureZ);
    applyPaddle(aiPaddle, disp.ax, disp.az, true, swing.ai, swing.aiUp, swing.aiSide, 0, 0);

    // --- 拖尾（发球准备时球在手中，不画拖尾避免跨台连线；带旋转色调/弧度） ---
    var ballSpin = (inMatch && ball.spin) ? ball.spin : null;
    var spinTop = ballSpin ? clamp(num(ballSpin.top), -1, 1) : 0;
    var spinSide = ballSpin ? clamp(num(ballSpin.side), -1, 1) : 0;
    updateTrail(bx, by, bz, dt, ballVisible && !(inMatch && phase === 'serveReady'), spinTop, spinSide);

    // --- 事件兜底（若事件未转发进来，用状态变化推断） ---
    var scoreP = s.score ? num(s.score.player) : 0;
    var scoreA = s.score ? num(s.score.ai) : 0;
    var hits = s.rally ? num(s.rally.hits) : 0;
    if (lastScreen === 'match' && inMatch && !eventsThisFrame) {
      if (scoreP > lastScoreP || scoreA > lastScoreA) {
        burst(bx, by, bz, 20, scoreP > lastScoreP ? PAL_WARM : PAL_COOL, 2.0, 0.5, 0.2, 2.0);
        addShake(0.05);
      }
      if (hits > lastRallyHits && ballVisible) {
        var byPlayer = (s.rally && s.rally.lastHitter === 'player') || (ball.lastHitBy === 'player');
        if (byPlayer) {
          swing.player = 1;
          swing.playerUp = lastGesture.nyTop;
          swing.playerSide = lastGesture.nx;
          burst(bx, by, bz, 10, PAL_WARM, 1.8, 0.36, 0.18, 1.8);
        } else {
          swing.ai = 1;
          swing.aiUp = 0;
          swing.aiSide = 0;
          burst(bx, by, bz, 8, PAL_COOL, 1.5, 0.34, 0.16, 1.6);
        }
        addShake(0.02);
      }
    }
    lastScoreP = scoreP;
    lastScoreA = scoreA;
    lastRallyHits = hits;
    lastScreen = s.screen || '';
    eventsThisFrame = false;

    // --- 粒子 ---
    updateParticles(dt);

    // --- 相机 ---
    if (inMatch) {
      var followX = clamp(bx * 0.16, -0.22, 0.22);
      desiredPos.set(followX, 1.78, 3.38);
      desiredLook.set(bx * 0.30, 0.84, -0.55);
    } else {
      var angle = Math.sin(animTime * 0.16) * 0.55;
      var rad = 4.6;
      desiredPos.set(Math.sin(angle) * rad, 2.3 + Math.sin(animTime * 0.3) * 0.12, Math.cos(angle) * rad);
      desiredLook.set(0, 0.82, -0.25);
    }
    var camK = 1 - Math.exp(-dt * (inMatch ? 5.5 : 2.2));
    camPos.lerp(desiredPos, camK);
    camLook.lerp(desiredLook, camK);

    camera.position.copy(camPos);
    camera.lookAt(camLook);

    if (shakeAmp > 0.0003) {
      shakeTime += dt;
      camera.position.x += Math.sin(shakeTime * 57.3) * shakeAmp;
      camera.position.y += Math.sin(shakeTime * 71.7 + 1.3) * shakeAmp * 0.7;
      camera.rotation.z += Math.sin(shakeTime * 63.1) * shakeAmp * 0.09;
      shakeAmp *= Math.exp(-dt * 8.5);
    } else {
      shakeAmp = 0;
    }

    renderer.render(scene, camera);
  }

  // up: 上挑(+)/下切(-)；side: 横拉方向；postureX/Z: 持拍手势倾角（仅玩家）
  function applyPaddle(mesh, x, z, isAI, sw, up, side, postureX, postureZ) {
    var p = 1 - sw;
    var e = sw > 0 ? Math.sin(clamp(p, 0, 1) * Math.PI) : 0;
    var fwd = isAI ? 1 : -1;
    var upPos = Math.max(0, up);
    var upNeg = Math.max(0, -up);
    // 无明显手势时退化为轻平击前探
    var flatW = Math.max(0, 1 - Math.max(Math.abs(up), Math.abs(side)) * 2.5);
    mesh.position.set(
      x + e * side * 0.075,
      TABLE_Y + 0.125 + e * (upPos * 0.09 - upNeg * 0.07),
      z + e * fwd * (0.05 * flatW + 0.035 * (1 - flatW))
    );
    // 上挑：前倾向上刷；下切：后仰向下切；横拉：绕 Z 侧摆
    var rotX = -0.32 + postureX - e * (0.35 * flatW + upPos * 0.75 - upNeg * 0.55);
    var rotZ = postureZ - e * side * 0.72;
    mesh.rotation.set(rotX, isAI ? Math.PI : 0, rotZ, 'YXZ');
  }

  window.PPRender = {
    init: init,
    frame: frame,
    consume: onEvents,
    onEvents: onEvents,
    addShake: addShake
  };
})();
