const fs = require('fs');
const path = require('path');
const { Resvg } = require('@resvg/resvg-js');

const root = path.resolve(__dirname, '..');
const buildDir = path.join(root, 'build');
const assetsDir = path.join(root, 'electron', 'assets');
fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(assetsDir, { recursive: true });

/* ------------------------------------------------------------------ */
/*  App icon                                                           */
/* ------------------------------------------------------------------ */

const iconSvg = `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#151a35"/>
      <stop offset="0.55" stop-color="#0b0e1e"/>
      <stop offset="1" stop-color="#070912"/>
    </linearGradient>
    <linearGradient id="aurora" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#8b7bff"/>
      <stop offset="0.5" stop-color="#4f8cff"/>
      <stop offset="1" stop-color="#3dd6f5"/>
    </linearGradient>
    <linearGradient id="screen" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#191f3d"/>
      <stop offset="1" stop-color="#0c1022"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="30%" r="70%">
      <stop offset="0" stop-color="#7c5cff" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#7c5cff" stop-opacity="0"/>
    </radialGradient>
    <filter id="soft" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="18"/>
    </filter>
  </defs>
  <rect width="512" height="512" rx="116" fill="url(#bg)"/>
  <circle cx="150" cy="110" r="170" fill="url(#glow)"/>
  <circle cx="408" cy="140" r="120" fill="#39d7ff" opacity="0.18" filter="url(#soft)"/>
  <circle cx="120" cy="420" r="130" fill="#ff5fa8" opacity="0.12" filter="url(#soft)"/>
  <rect x="76" y="112" width="360" height="248" rx="36" fill="url(#aurora)" opacity="0.95"/>
  <rect x="88" y="124" width="336" height="224" rx="27" fill="url(#screen)"/>
  <rect x="112" y="150" width="120" height="16" rx="8" fill="#ffffff" opacity="0.9"/>
  <rect x="112" y="182" width="76" height="12" rx="6" fill="#8b93b5" opacity="0.7"/>
  <rect x="112" y="214" width="150" height="10" rx="5" fill="#5b6385" opacity="0.65"/>
  <rect x="112" y="236" width="112" height="10" rx="5" fill="#5b6385" opacity="0.45"/>
  <path d="M296 206 L356 242 L322 252 L338 294 L318 302 L302 260 L278 278 Z" fill="url(#aurora)" transform="translate(8 4)"/>
  <path d="M304 196 L360 230 L328 240 L344 278 L326 286 L310 248 L288 264 Z" fill="#ffffff"/>
  <rect x="196" y="360" width="120" height="26" rx="13" fill="url(#aurora)"/>
  <rect x="156" y="402" width="200" height="26" rx="13" fill="#1b2242" stroke="#3a4778" stroke-width="2"/>
  <circle cx="180" cy="415" r="7" fill="#3ddc97"/>
  <circle cx="256" cy="415" r="7" fill="#8b7bff"/>
  <circle cx="332" cy="415" r="7" fill="#3dd6f5"/>
</svg>`;

/* ------------------------------------------------------------------ */
/*  Demo desktop (1440 × 900)                                          */
/* ------------------------------------------------------------------ */

function iconTile(x, y, size, fill, glyph) {
  const r = size * 0.28;
  return `
    <rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${r}" fill="${fill}"/>
    ${glyph}
  `;
}

const windowChrome = (x, y, w, title) => `
  <path d="M${x + 20} ${y} h${w - 40} a20 20 0 0 1 20 20 v24 h-${w} v-24 a20 20 0 0 1 20 -20 z" fill="#11162b" opacity="0.92"/>
  <line x1="${x}" y1="${y + 44}" x2="${x + w}" y2="${y + 44}" stroke="rgba(255,255,255,0.08)"/>
  <circle cx="${x + 26}" cy="${y + 22}" r="6" fill="#ff5f6d"/>
  <circle cx="${x + 46}" cy="${y + 22}" r="6" fill="#ffc857"/>
  <circle cx="${x + 66}" cy="${y + 22}" r="6" fill="#3ddc97"/>
  <text x="${x + w / 2}" y="${y + 27}" text-anchor="middle" fill="#aab3d1" font-size="13.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">${title}</text>
`;

const navItem = (x, y, label, active = false, dot = '#8b7bff') => `
  <rect x="${x}" y="${y - 22}" width="174" height="36" rx="10" fill="${active ? 'rgba(124,92,255,0.16)' : 'transparent'}" ${active ? 'stroke="rgba(139,123,255,0.35)"' : ''}/>
  <circle cx="${x + 20}" cy="${y - 4}" r="5" fill="${active ? dot : '#6f7897'}" opacity="${active ? 1 : 0.65}"/>
  <text x="${x + 38}" y="${y + 1}" fill="${active ? '#eef1ff' : '#8f99b8'}" font-size="14" font-weight="${active ? 600 : 400}" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">${label}</text>
`;

const statCard = (x, y, label, value, hint, accent) => `
  <rect x="${x}" y="${y}" width="208" height="112" rx="16" fill="rgba(255,255,255,0.035)" stroke="rgba(255,255,255,0.07)"/>
  <rect x="${x + 18}" y="${y + 18}" width="34" height="34" rx="10" fill="${accent}" opacity="0.22"/>
  <circle cx="${x + 35}" cy="${y + 35}" r="7" fill="${accent}"/>
  <text x="${x + 64}" y="${y + 41}" fill="#8f99b8" font-size="13" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">${label}</text>
  <text x="${x + 18}" y="${y + 80}" fill="#f4f6ff" font-size="25" font-weight="700" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">${value}</text>
  <text x="${x + 18}" y="${y + 100}" fill="#6f7b9e" font-size="12" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">${hint}</text>
`;

const dockIcon = (cx, cy, fill, inner) => `
  <g>
    <rect x="${cx - 21}" y="${cy - 21}" width="42" height="42" rx="12" fill="${fill}"/>
    ${inner}
  </g>
`;

function buildDemoSvg() {
  const bars = Array.from({ length: 26 }, (_, i) => {
    const h = 10 + Math.round(26 * Math.abs(Math.sin(i * 1.73 + 0.4)) + 6 * Math.sin(i * 0.62));
    return `<rect x="${1124 + i * 9.3}" y="${402 - h}" width="6" height="${h}" rx="3" fill="url(#barGrad)" opacity="${0.55 + (i % 4) * 0.12}"/>`;
  }).join('');

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="900" viewBox="0 0 1440 900">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#080a16"/>
      <stop offset="0.5" stop-color="#0a0d1d"/>
      <stop offset="1" stop-color="#06070e"/>
    </linearGradient>
    <radialGradient id="auroraA" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#7c5cff" stop-opacity="0.62"/>
      <stop offset="0.55" stop-color="#7c5cff" stop-opacity="0.18"/>
      <stop offset="1" stop-color="#7c5cff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="auroraB" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#2ed3ff" stop-opacity="0.42"/>
      <stop offset="0.6" stop-color="#2ed3ff" stop-opacity="0.1"/>
      <stop offset="1" stop-color="#2ed3ff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="auroraC" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#ff5fa8" stop-opacity="0.32"/>
      <stop offset="1" stop-color="#ff5fa8" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="glass" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#121833" stop-opacity="0.94"/>
      <stop offset="1" stop-color="#0b0f1f" stop-opacity="0.94"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#8b7bff"/>
      <stop offset="0.55" stop-color="#5b8dff"/>
      <stop offset="1" stop-color="#3dd6f5"/>
    </linearGradient>
    <linearGradient id="barGrad" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0" stop-color="#5b8dff" stop-opacity="0.35"/>
      <stop offset="1" stop-color="#7ee2ff"/>
    </linearGradient>
    <linearGradient id="greenGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#3ddc97"/>
      <stop offset="1" stop-color="#3dd6f5"/>
    </linearGradient>
    <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#8b7bff"/>
      <stop offset="0.6" stop-color="#4f8cff"/>
      <stop offset="1" stop-color="#3dd6f5"/>
    </linearGradient>
    <filter id="blur40" x="-60%" y="-60%" width="220%" height="220%">
      <feGaussianBlur stdDeviation="40"/>
    </filter>
    <filter id="blur12" x="-40%" y="-40%" width="180%" height="180%">
      <feGaussianBlur stdDeviation="12"/>
    </filter>
    <pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse">
      <path d="M 48 0 L 0 0 0 48" fill="none" stroke="rgba(255,255,255,0.035)" stroke-width="1"/>
    </pattern>
    <clipPath id="mainWindow"><rect x="150" y="104" width="920" height="626" rx="20"/></clipPath>
  </defs>

  <!-- wallpaper -->
  <rect width="1440" height="900" fill="url(#bg)"/>
  <circle cx="270" cy="180" r="430" fill="url(#auroraA)" filter="url(#blur40)"/>
  <circle cx="1160" cy="140" r="380" fill="url(#auroraB)" filter="url(#blur40)"/>
  <circle cx="760" cy="820" r="420" fill="url(#auroraC)" filter="url(#blur40)"/>
  <rect width="1440" height="900" fill="url(#grid)" opacity="0.7"/>
  <path d="M-40 560 C 260 400, 420 640, 700 480 S 1180 340, 1500 520" fill="none" stroke="url(#accent)" stroke-width="2" opacity="0.16"/>
  <path d="M-40 610 C 260 450, 420 690, 700 530 S 1180 390, 1500 570" fill="none" stroke="url(#accent)" stroke-width="1.5" opacity="0.1"/>
  ${Array.from({ length: 36 }, (_, i) => {
    const x = (i * 197 + 43) % 1440;
    const y = (i * 131 + 61) % 760 + 30;
    const r = (i % 3) + 0.8;
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="#ffffff" opacity="${0.1 + (i % 5) * 0.06}"/>`;
  }).join('')}

  <!-- top bar -->
  <rect x="0" y="0" width="1440" height="44" fill="rgba(7,9,18,0.72)"/>
  <line x1="0" y1="44" x2="1440" y2="44" stroke="rgba(255,255,255,0.07)"/>
  <rect x="22" y="13" width="18" height="18" rx="6" fill="url(#accent)"/>
  <circle cx="31" cy="22" r="4" fill="#080a16"/>
  <text x="50" y="27" fill="#eef1ff" font-size="14" font-weight="700" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">Lumina OS</text>
  <text x="156" y="27" fill="#6f7b9e" font-size="12.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">工作区 1</text>
  <rect x="604" y="9" width="232" height="26" rx="13" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.08)"/>
  <circle cx="622" cy="22" r="4" fill="#3ddc97"/>
  <text x="720" y="26.5" text-anchor="middle" fill="#b9c2de" font-size="12.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">演示桌面 · 1280 像素工作区</text>
  <text x="1230" y="27" fill="#dfe5fa" font-size="13" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">12月19日 周五  14:32</text>
  <circle cx="1400" cy="22" r="5" fill="#3ddc97"/>
  <circle cx="1420" cy="22" r="5" fill="#6f7b9e" opacity="0.6"/>

  <!-- desktop icons -->
  <g>
    <rect x="34" y="92" width="50" height="40" rx="9" fill="#26315e" stroke="rgba(255,255,255,0.12)"/>
    <path d="M34 100 h22 l8 8 h20 v24 h-50 z" fill="#4f8cff" opacity="0.85" transform="translate(0 2)"/>
    <text x="59" y="152" text-anchor="middle" fill="#c8d0e8" font-size="11.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">项目文件</text>
    <rect x="34" y="184" width="50" height="46" rx="9" fill="#1a2140" stroke="rgba(255,255,255,0.1)"/>
    <path d="M48 198 h22 l-3 24 h-16 z" fill="#8b93b5" opacity="0.8"/>
    <text x="59" y="248" text-anchor="middle" fill="#c8d0e8" font-size="11.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">回收站</text>
  </g>

  <!-- main window -->
  <g filter="url(#blur12)" opacity="0.35">
    <rect x="156" y="118" width="920" height="626" rx="20" fill="#03040a"/>
  </g>
  <g clip-path="url(#mainWindow)">
    <rect x="150" y="104" width="920" height="626" fill="url(#glass)"/>
    <rect x="150" y="148" width="196" height="582" fill="#0a0e1c"/>
    <line x1="346" y1="148" x2="346" y2="730" stroke="rgba(255,255,255,0.06)"/>
    <circle cx="180" cy="128" r="5.5" fill="#ff5f6d"/>
    <circle cx="198" cy="128" r="5.5" fill="#ffc857"/>
    <circle cx="216" cy="128" r="5.5" fill="#3ddc97"/>
    <text x="610" y="133" text-anchor="middle" fill="#aab3d1" font-size="13" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">lumina — 远程工作台</text>

    <!-- sidebar -->
    <rect x="170" y="170" width="28" height="28" rx="9" fill="url(#accent)"/>
    <text x="208" y="190" fill="#f1f4ff" font-size="15" font-weight="700" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">Lumina</text>
    <text x="170" y="242" fill="#5f6a8c" font-size="10.5" letter-spacing="1.4" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">工作空间</text>
    ${navItem(162, 276, '工作台', true)}
    ${navItem(162, 318, '远程连接')}
    ${navItem(162, 360, '文件管理')}
    ${navItem(162, 402, '终端')}
    ${navItem(162, 444, '系统设置')}
    <text x="170" y="522" fill="#5f6a8c" font-size="10.5" letter-spacing="1.4" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">我的标签</text>
    <circle cx="180" cy="552" r="4" fill="#8b7bff"/><text x="194" y="557" fill="#95a0bf" font-size="12.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">生产环境</text>
    <circle cx="180" cy="584" r="4" fill="#3dd6f5"/><text x="194" y="589" fill="#95a0bf" font-size="12.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">实验室</text>
    <rect x="166" y="642" width="164" height="62" rx="12" fill="rgba(124,92,255,0.12)" stroke="rgba(139,123,255,0.25)"/>
    <text x="180" y="666" fill="#cfd6ef" font-size="12" font-weight="600" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">会话已加密</text>
    <text x="180" y="686" fill="#7d88a8" font-size="11" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">SSH 隧道 · AES-256</text>

    <!-- main content -->
    <text x="378" y="194" fill="#f4f6ff" font-size="27" font-weight="700" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">下午好，Jerry</text>
    <text x="378" y="222" fill="#8490b0" font-size="13.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">你已经连续专注 2 小时 35 分钟，一切都运行得很顺利。</text>
    <rect x="990" y="174" width="46" height="46" rx="14" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.1)"/>
    <circle cx="1013" cy="197" r="8" fill="none" stroke="#9aa5c4" stroke-width="2"/>
    <path d="M1013 203 v7" stroke="#9aa5c4" stroke-width="2" stroke-linecap="round"/>

    ${statCard(378, 248, '活跃会话', '3', '较昨日 +1', '#8b7bff')}
    ${statCard(600, 248, '网络吞吐', '2.4 MB/s', '连接稳定 · 24 ms', '#3dd6f5')}
    ${statCard(822, 248, '已保存主机', '12', '4 个收藏连接', '#3ddc97')}

    <!-- terminal card -->
    <rect x="378" y="382" width="652" height="212" rx="16" fill="#070a15" stroke="rgba(255,255,255,0.08)"/>
    <rect x="378" y="382" width="652" height="38" rx="16" fill="rgba(255,255,255,0.035)"/>
    <circle cx="400" cy="401" r="5" fill="#ff5f6d"/><circle cx="416" cy="401" r="5" fill="#ffc857"/><circle cx="432" cy="401" r="5" fill="#3ddc97"/>
    <text x="640" y="406" text-anchor="middle" fill="#7d88a8" font-size="12" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">lumina@studio: ~</text>
    <text x="400" y="450" fill="#7ee2ff" font-family="JetBrains Mono, DejaVu Sans Mono, monospace" font-size="13">➜  ~  lumina connect prod-server-01 --ssh</text>
    <text x="400" y="476" fill="#8f99b8" font-family="JetBrains Mono, DejaVu Sans Mono, monospace" font-size="13">  ✓ SSH 隧道已建立    ✓ 认证通过（VeNCrypt）    ✓ 60 FPS</text>
    <text x="400" y="502" fill="#8f99b8" font-family="JetBrains Mono, DejaVu Sans Mono, monospace" font-size="13">  桌面分辨率 2560×1440 · 当前画质 高清 · 延迟 18 ms</text>
    <text x="400" y="528" fill="#3ddc97" font-family="JetBrains Mono, DejaVu Sans Mono, monospace" font-size="13">  会话已安全连接，开始你的工作吧。</text>
    <text x="400" y="562" fill="#6f7b9e" font-family="JetBrains Mono, DejaVu Sans Mono, monospace" font-size="13">lumina@studio:~$ <tspan fill="#8b7bff">▍</tspan></text>

    <!-- recent list -->
    <rect x="378" y="612" width="652" height="92" rx="16" fill="rgba(255,255,255,0.03)" stroke="rgba(255,255,255,0.06)"/>
    <text x="398" y="638" fill="#aab3d1" font-size="12.5" font-weight="600" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">最近连接</text>
    <circle cx="406" cy="668" r="5" fill="#3ddc97"/>
    <text x="420" y="672" fill="#e8ecfa" font-size="12.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">prod-server-01</text>
    <text x="560" y="672" fill="#6f7b9e" font-size="12" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">192.168.10.21:5901</text>
    <text x="1010" y="672" text-anchor="end" fill="#7d88a8" font-size="11.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">刚刚</text>
    <circle cx="406" cy="692" r="5" fill="#4f8cff"/>
    <text x="420" y="696" fill="#c8d0e8" font-size="12.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">lab-gpu-02</text>
    <text x="560" y="696" fill="#6f7b9e" font-size="12" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">10.20.0.8:5900</text>
    <text x="1010" y="696" text-anchor="end" fill="#7d88a8" font-size="11.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">2 小时前</text>
  </g>
  <rect x="150" y="104" width="920" height="626" rx="20" fill="none" stroke="rgba(255,255,255,0.11)"/>

  <!-- system monitor window -->
  <g filter="url(#blur12)" opacity="0.3">
    <rect x="1092" y="176" width="302" height="410" rx="18" fill="#03040a"/>
  </g>
  <rect x="1086" y="170" width="302" height="410" rx="18" fill="url(#glass)" stroke="rgba(255,255,255,0.1)"/>
  <text x="1110" y="204" fill="#f1f4ff" font-size="14.5" font-weight="600" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">系统状态</text>
  <circle cx="1360" cy="198" r="4" fill="#3ddc97"/>
  <text x="1336" y="202" text-anchor="end" fill="#7d88a8" font-size="11.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">实时</text>

  <!-- gauge -->
  <circle cx="1237" cy="278" r="50" fill="none" stroke="rgba(255,255,255,0.07)" stroke-width="10"/>
  <circle cx="1237" cy="278" r="50" fill="none" stroke="url(#ringGrad)" stroke-width="10" stroke-linecap="round" stroke-dasharray="245 314" transform="rotate(-90 1237 278)"/>
  <text x="1237" y="276" text-anchor="middle" fill="#f4f6ff" font-size="26" font-weight="700" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">78%</text>
  <text x="1237" y="298" text-anchor="middle" fill="#8490b0" font-size="11" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">CPU 负载</text>

  <!-- bars -->
  <text x="1112" y="352" fill="#6f7b9e" font-size="11" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">近 30 秒活动</text>
  <g>${bars}</g>

  <!-- metric rows -->
  <g>
    <text x="1112" y="432" fill="#aab3d1" font-size="12.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">内存</text>
    <text x="1364" y="432" text-anchor="end" fill="#e6ebfa" font-size="12.5" font-family="JetBrains Mono, DejaVu Sans Mono, monospace">12.4 / 32 GB</text>
    <rect x="1112" y="442" width="252" height="7" rx="3.5" fill="rgba(255,255,255,0.07)"/>
    <rect x="1112" y="442" width="98" height="7" rx="3.5" fill="url(#greenGrad)"/>

    <text x="1112" y="478" fill="#aab3d1" font-size="12.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">网络下行</text>
    <text x="1364" y="478" text-anchor="end" fill="#e6ebfa" font-size="12.5" font-family="JetBrains Mono, DejaVu Sans Mono, monospace">2.4 MB/s</text>
    <rect x="1112" y="488" width="252" height="7" rx="3.5" fill="rgba(255,255,255,0.07)"/>
    <rect x="1112" y="488" width="170" height="7" rx="3.5" fill="url(#ringGrad)"/>

    <text x="1112" y="524" fill="#aab3d1" font-size="12.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">磁盘</text>
    <text x="1364" y="524" text-anchor="end" fill="#e6ebfa" font-size="12.5" font-family="JetBrains Mono, DejaVu Sans Mono, monospace">128 / 512 GB</text>
    <rect x="1112" y="534" width="252" height="7" rx="3.5" fill="rgba(255,255,255,0.07)"/>
    <rect x="1112" y="534" width="64" height="7" rx="3.5" fill="#8b7bff"/>
  </g>
  <rect x="1112" y="552" width="252" height="1" fill="rgba(255,255,255,0.07)"/>
  <circle cx="1120" cy="564" r="4" fill="#3ddc97"/>
  <text x="1132" y="568" fill="#95a0bf" font-size="11.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">所有服务运行正常</text>

  <!-- note card -->
  <rect x="1086" y="606" width="302" height="118" rx="18" fill="url(#glass)" stroke="rgba(255,255,255,0.1)"/>
  <text x="1110" y="636" fill="#8f99b8" font-size="11.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">今日专注</text>
  <text x="1110" y="676" fill="#f4f6ff" font-size="28" font-weight="700" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">2h 35m</text>
  <circle cx="1352" cy="658" r="22" fill="rgba(139,123,255,0.16)" stroke="rgba(139,123,255,0.4)"/>
  <path d="M1344 658 l6 6 l11 -12" fill="none" stroke="#b6a9ff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="1110" y="702" fill="#6f7b9e" font-size="11.5" font-family="Noto Sans CJK SC, DejaVu Sans, sans-serif">点击体验缩放、截图、录制与剪贴板</text>

  <!-- dock -->
  <g filter="url(#blur12)" opacity="0.35">
    <rect x="478" y="814" width="484" height="66" rx="22" fill="#000000"/>
  </g>
  <rect x="478" y="808" width="484" height="66" rx="22" fill="rgba(15,19,36,0.8)" stroke="rgba(255,255,255,0.11)"/>
  ${dockIcon(524, 841, 'url(#accent)', '<circle cx="524" cy="841" r="8" fill="rgba(8,10,22,0.55)"/>')}
  ${dockIcon(588, 841, '#1b2449', '<rect x="575" y="830" width="26" height="20" rx="4" fill="none" stroke="#8fd6ff" stroke-width="2.2"/><path d="M581 856 h14" stroke="#8fd6ff" stroke-width="2.2" stroke-linecap="round"/>')}
  ${dockIcon(652, 841, '#183b35', '<path d="M641 837 l11 -6 l11 6 v11 l-11 6 l-11 -6 z" fill="none" stroke="#62e2ba" stroke-width="2.2" stroke-linejoin="round"/>')}
  ${dockIcon(716, 841, '#3a2440', '<circle cx="716" cy="841" r="9" fill="none" stroke="#ff9ac8" stroke-width="2.2"/><path d="M716 832 v9 l6 4" stroke="#ff9ac8" stroke-width="2.2" stroke-linecap="round"/>')}
  ${dockIcon(780, 841, '#1b2449', '<path d="M769 840 l7 -7 l7 7 M771 839 v9 h10 v-9" fill="none" stroke="#b6a9ff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>')}
  ${dockIcon(844, 841, '#183b35', '<circle cx="844" cy="841" r="4" fill="#62e2ba"/><circle cx="844" cy="832" r="2.4" fill="#62e2ba" opacity="0.7"/><circle cx="844" cy="850" r="2.4" fill="#62e2ba" opacity="0.7"/>')}
  <rect x="892" y="826" width="1" height="30" fill="rgba(255,255,255,0.12)"/>
  ${dockIcon(924, 841, '#2a2f4d', '<path d="M917 834 h14 M917 841 h14 M917 848 h9" stroke="#c8d0e8" stroke-width="2.2" stroke-linecap="round"/>')}
  <circle cx="524" cy="868" r="2.4" fill="#b6a9ff"/>
  <circle cx="652" cy="868" r="2.4" fill="#62e2ba"/>
</svg>`;
}

function render(svg, width, outFile) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: {
      loadSystemFonts: true,
      defaultFontFamily: 'Noto Sans CJK SC',
    },
  });
  const png = resvg.render().asPng();
  fs.writeFileSync(outFile, png);
  console.log('generated', path.relative(root, outFile), `${(png.length / 1024).toFixed(1)} KB`);
}

render(iconSvg, 512, path.join(buildDir, 'icon.png'));
fs.writeFileSync(path.join(buildDir, 'icon.svg'), iconSvg);
render(iconSvg, 256, path.join(assetsDir, 'icon-256.png'));
render(buildDemoSvg(), 1440, path.join(assetsDir, 'demo-desktop.png'));
